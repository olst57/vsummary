"""VSummary MySQL schema migration 入口。

迁移由启动器或发布流程显式调用，不能在导入模块或普通 API 请求中隐式执行。
"""

from __future__ import annotations

import argparse
import ast
from pathlib import Path
from typing import TYPE_CHECKING

from sqlalchemy import text

from backend.video_summary.infrastructure.persistence.database import DatabaseOptions

if TYPE_CHECKING:
    from alembic.config import Config


def expected_head_revisions(migrations_dir: Path | None = None) -> frozenset[str] | None:
    """用 AST 静态解析 migrations/versions 计算代码声明的 head revision 集合。

    无需导入 alembic 或执行迁移脚本；同时校验迁移 DAG 完整性（无重复 revision、
    父节点均存在、无环/自环、无断连环）。若任意迁移文件结构非字面量或图结构异常，
    返回 ``None``，调用方将保守回退到完整的 ``upgrade_to_head``。
    """

    versions_dir = (migrations_dir or Path(__file__).with_name("migrations")) / "versions"
    if not versions_dir.is_dir():
        return None
    parents_by_rev: dict[str, tuple[str, ...]] = {}
    for path in sorted(versions_dir.glob("*.py")):
        if path.name == "__init__.py":
            continue
        parsed_rev = _extract_revision_links(path)
        if parsed_rev is None:
            return None
        revision, parents = parsed_rev
        if revision in parents_by_rev:
            return None
        parents_by_rev[revision] = parents
    if not parents_by_rev:
        return None
    referenced_parents: set[str] = set()
    for parents in parents_by_rev.values():
        for parent in parents:
            if parent not in parents_by_rev:
                return None
            referenced_parents.add(parent)
    heads = frozenset(parents_by_rev.keys() - referenced_parents)
    if not heads:
        return None
    if not _is_valid_acyclic_migration_graph(parents_by_rev, heads):
        return None
    return heads


def _is_valid_acyclic_migration_graph(
    parents_by_rev: dict[str, tuple[str, ...]],
    heads: frozenset[str],
) -> bool:
    """用显式栈做迭代三色 DFS，验证从 heads 沿 down_revision 遍历无环且覆盖全部节点。"""
    state: dict[str, int] = {}  # 0/absent=unvisited, 1=visiting, 2=visited
    for head in heads:
        if state.get(head, 0) == 2:
            continue
        stack: list[tuple[str, int]] = [(head, 0)]
        state[head] = 1
        while stack:
            node, parent_index = stack[-1]
            parents = parents_by_rev[node]
            if parent_index < len(parents):
                stack[-1] = (node, parent_index + 1)
                parent = parents[parent_index]
                parent_state = state.get(parent, 0)
                if parent_state == 1:
                    return False
                if parent_state == 0:
                    state[parent] = 1
                    stack.append((parent, 0))
            else:
                state[node] = 2
                stack.pop()
    return len(state) == len(parents_by_rev)


def is_database_at_head(connection, *, migrations_dir: Path | None = None) -> bool:
    """用已有数据库连接查 ``alembic_version`` 并与代码 head 集合精确比对。

    表不存在、空表、重复行、空白/非字符串行、旧版备份、降级/未知版本或 head 漂移
    均返回 ``False``，确保不会静默跳过任何需要执行或需要报错的迁移。
    """

    expected = expected_head_revisions(migrations_dir)
    if not expected:
        return False
    try:
        rows = connection.execute(text("SELECT version_num FROM alembic_version")).scalars().all()
    except Exception:
        return False
    if len(rows) != len(expected):
        return False
    if not all(isinstance(item, str) for item in rows):
        return False
    current = frozenset(rows)
    if len(current) != len(rows):
        return False
    return current == expected


def _extract_revision_links(path: Path) -> tuple[str, tuple[str, ...]] | None:
    try:
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    except (OSError, SyntaxError, UnicodeDecodeError):
        return None
    revision: str | None = None
    has_down_revision = False
    down_revision_value: object = None
    for node in tree.body:
        target_name: str | None = None
        value_node: ast.AST | None = None
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            target_name = node.targets[0].id
            value_node = node.value
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            target_name = node.target.id
            value_node = node.value
        if target_name not in {"revision", "down_revision"} or value_node is None:
            continue
        try:
            literal = ast.literal_eval(value_node)
        except (ValueError, TypeError):
            return None
        if target_name == "revision":
            if not isinstance(literal, str) or not literal.strip():
                return None
            revision = literal.strip()
        else:
            has_down_revision = True
            down_revision_value = literal
    if revision is None or not has_down_revision:
        return None
    if down_revision_value is None:
        return revision, ()
    if isinstance(down_revision_value, str):
        return revision, (down_revision_value.strip(),) if down_revision_value.strip() else ()
    if isinstance(down_revision_value, (tuple, list)) and all(isinstance(item, str) for item in down_revision_value):
        return revision, tuple(item.strip() for item in down_revision_value if item.strip())
    return None


def build_alembic_config(options: DatabaseOptions) -> Config:
    """为当前包内迁移目录构造 Alembic 配置。"""

    from alembic.config import Config

    migrations_dir = Path(__file__).with_name("migrations")
    config = Config()
    config.set_main_option("script_location", str(migrations_dir))
    config.set_main_option("sqlalchemy.url", options.url)
    config.attributes["database_url"] = options.url
    return config


def upgrade_to_head(options: DatabaseOptions) -> None:
    """把数据库升级到当前应用支持的最新 Schema。"""

    from alembic import command

    command.upgrade(build_alembic_config(options), "head")


def current_revision(options: DatabaseOptions) -> str | None:
    """读取当前 Alembic revision；空数据库返回 ``None``。"""

    from alembic import command

    config = build_alembic_config(options)
    script = command.current(config, verbose=False)
    return str(script) if script is not None else None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Upgrade the VSummary MySQL schema.")
    parser.add_argument("--database-url", required=True)
    args = parser.parse_args(argv)
    upgrade_to_head(DatabaseOptions(url=args.database_url))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
