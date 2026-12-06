"""Tests for the desktop-shell local import / relink route helpers (M2-B).

Dependency-free on purpose: the helpers are pure standard library, so these
run on a bare Python 3.14 (no fastapi / pydantic / sqlalchemy needed). The
FastAPI route module itself is validated statically with ``ast`` because the
web stack is not installed on the build machine.
"""

from __future__ import annotations

import ast
import unittest
from pathlib import Path

from tests import _path_setup  # noqa: F401

from backend.local.local_import_helpers import (
    inspect_local_media_paths,
    normalize_source_paths,
    resolve_optional_path,
)


REPO_ROOT = Path(__file__).resolve().parents[1]
ROUTE_MODULE_PATH = REPO_ROOT / "src" / "backend" / "local" / "routes" / "local_import.py"
HELPER_MODULE_PATH = REPO_ROOT / "src" / "backend" / "local" / "local_import_helpers.py"

REQUIRED_ROUTE_PATHS = (
    "/api/import/local/select",
    "/api/import/local/inspect-paths",
    "/api/videos/{series_id}/{video_id}/relink",
    "/api/series/{series_id}/relink-folder",
)
FORBIDDEN_IMPORT_PREFIXES = ("backend.core", "backend.video_summary")

EMPTY_INSPECTION = {
    "source_paths": [],
    "hardlink_available": True,
    "incompatible_source_names": [],
}


def read_module(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def parse_module(path: Path) -> ast.Module:
    return ast.parse(read_module(path), filename=str(path))


def collect_decorated_route_paths(tree: ast.Module) -> list[str]:
    """Every string literal passed to ``router.<verb>(...)`` decorators."""
    paths: list[str] = []
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        for decorator in node.decorator_list:
            if not isinstance(decorator, ast.Call):
                continue
            func = decorator.func
            if not (
                isinstance(func, ast.Attribute)
                and isinstance(func.value, ast.Name)
                and func.value.id == "router"
            ):
                continue
            for argument in decorator.args:
                if isinstance(argument, ast.Constant) and isinstance(argument.value, str):
                    paths.append(argument.value)
    return paths


def collect_imported_modules(tree: ast.Module) -> list[str]:
    modules: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            modules.extend(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            if node.level:
                # Relative import: no absolute module name to judge here.
                continue
            if node.module:
                modules.append(node.module)
    return modules


def find_function(tree: ast.Module, name: str) -> ast.FunctionDef:
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name == name:
            return node
    raise AssertionError(f"{name} is not a module-level function of local_import.py")


def find_class(tree: ast.Module, name: str) -> ast.ClassDef:
    for node in tree.body:
        if isinstance(node, ast.ClassDef) and node.name == name:
            return node
    raise AssertionError(f"{name} is not a module-level class of local_import.py")


class NormalizeSourcePathsTests(unittest.TestCase):
    def test_none_and_empty_sequences_normalize_to_empty_list(self) -> None:
        self.assertEqual(normalize_source_paths(None), [])
        self.assertEqual(normalize_source_paths([]), [])
        self.assertEqual(normalize_source_paths(()), [])

    def test_strips_whitespace_and_drops_blank_entries(self) -> None:
        raw = ["  C:/media/a.mp4 ", "", "   ", "C:/media/b.mp4\n"]

        self.assertEqual(normalize_source_paths(raw), ["C:/media/a.mp4", "C:/media/b.mp4"])

    def test_dedupes_keeping_first_appearance_order(self) -> None:
        raw = ["b.mp4", "a.mp4", "b.mp4", "  b.mp4  ", "c.mp4"]

        self.assertEqual(normalize_source_paths(raw), ["b.mp4", "a.mp4", "c.mp4"])

    def test_all_blank_entries_produce_empty_list(self) -> None:
        self.assertEqual(normalize_source_paths(["", " ", "\t"]), [])

    def test_non_string_entries_are_ignored_instead_of_raising(self) -> None:
        self.assertEqual(normalize_source_paths(["a.mp4", None, 7]), ["a.mp4"])  # type: ignore[list-item]


class InspectLocalMediaPathsTests(unittest.TestCase):
    def test_empty_input_matches_contract_literal(self) -> None:
        inspected = inspect_local_media_paths([], can_hardlink=lambda path: True)

        self.assertEqual(inspected, EMPTY_INSPECTION)
        self.assertEqual(list(inspected.keys()), ["source_paths", "hardlink_available", "incompatible_source_names"])

    def test_all_compatible_paths_keep_hardlink_available(self) -> None:
        inspected = inspect_local_media_paths(
            ["media/a.mp4", "media/b.mp4"],
            can_hardlink=lambda path: True,
        )

        self.assertEqual(
            inspected,
            {
                "source_paths": ["media/a.mp4", "media/b.mp4"],
                "hardlink_available": True,
                "incompatible_source_names": [],
            },
        )

    def test_partially_incompatible_paths_report_source_file_names_in_order(self) -> None:
        incompatible = {Path("other/a.mp4"), Path("other/b.mp4")}

        inspected = inspect_local_media_paths(
            ["other/a.mp4", "media/ok.mp4", "other/b.mp4"],
            can_hardlink=lambda path: path not in incompatible,
        )

        self.assertEqual(
            inspected,
            {
                "source_paths": ["other/a.mp4", "media/ok.mp4", "other/b.mp4"],
                "hardlink_available": False,
                "incompatible_source_names": ["a.mp4", "b.mp4"],
            },
        )

    def test_duplicate_incompatible_file_names_are_reported_once(self) -> None:
        inspected = inspect_local_media_paths(
            ["disk-d/clip.mp4", "disk-e/clip.mp4", "disk-e/clip.mp4"],
            can_hardlink=lambda path: False,
        )

        self.assertEqual(inspected["source_paths"], ["disk-d/clip.mp4", "disk-e/clip.mp4"])
        self.assertEqual(inspected["incompatible_source_names"], ["clip.mp4"])
        self.assertFalse(inspected["hardlink_available"])

    def test_blank_entries_are_dropped_before_the_hardlink_judgement(self) -> None:
        seen: list[Path] = []

        def can_hardlink(path: Path) -> bool:
            seen.append(path)
            return True

        inspected = inspect_local_media_paths(["  media/a.mp4  ", "", " "], can_hardlink=can_hardlink)

        self.assertEqual(inspected["source_paths"], ["media/a.mp4"])
        self.assertEqual(seen, [Path("media/a.mp4")])

    def test_can_hardlink_receives_path_objects(self) -> None:
        seen: list[object] = []

        def can_hardlink(path: Path) -> bool:
            seen.append(path)
            return True

        inspect_local_media_paths(["media/a.mp4", "media/b.mp4"], can_hardlink=can_hardlink)

        self.assertEqual(seen, [Path("media/a.mp4"), Path("media/b.mp4")])
        self.assertTrue(all(isinstance(item, Path) for item in seen))


class ResolveOptionalPathTests(unittest.TestCase):
    def test_explicit_path_wins_and_never_calls_the_picker(self) -> None:
        def picker() -> str | None:
            raise AssertionError("fallback picker must not be called for an explicit path")

        resolved = resolve_optional_path("media/explicit.mp4", picker)

        self.assertEqual(resolved, Path("media/explicit.mp4"))

    def test_explicit_path_is_trimmed(self) -> None:
        resolved = resolve_optional_path("  media/explicit.mp4  ", lambda: "media/picked.mp4")

        self.assertEqual(resolved, Path("media/explicit.mp4"))

    def test_blank_explicit_path_falls_back_to_the_picker(self) -> None:
        for explicit in (None, "", "   ", "\t\n"):
            with self.subTest(explicit=explicit):
                resolved = resolve_optional_path(explicit, lambda: "media/picked.mp4")

                self.assertEqual(resolved, Path("media/picked.mp4"))

    def test_missing_explicit_path_returns_the_picked_path(self) -> None:
        resolved = resolve_optional_path(None, lambda: "C:/videos/picked.mkv")

        self.assertEqual(resolved, Path("C:/videos/picked.mkv"))

    def test_cancelled_picker_returns_none(self) -> None:
        for picked in (None, "", "   "):
            with self.subTest(picked=picked):
                self.assertIsNone(resolve_optional_path(None, lambda picked=picked: picked))

    def test_blank_explicit_path_plus_cancelled_picker_returns_none(self) -> None:
        self.assertIsNone(resolve_optional_path("  ", lambda: None))


class RouteModuleStaticContractTests(unittest.TestCase):
    def test_route_module_parses(self) -> None:
        parse_module(ROUTE_MODULE_PATH)  # raises SyntaxError when broken

    def test_helper_module_parses_and_is_standard_library_only(self) -> None:
        tree = parse_module(HELPER_MODULE_PATH)

        imported = collect_imported_modules(tree)
        self.assertIn("pathlib", imported)
        self.assertIn("collections.abc", imported)
        for module in imported:
            self.assertFalse(
                module.startswith(("fastapi", "pydantic", "sqlalchemy", "uvicorn")),
                f"local_import_helpers.py must stay standard-library only, found {module}",
            )

    def test_contract_route_paths_are_registered(self) -> None:
        routes = collect_decorated_route_paths(parse_module(ROUTE_MODULE_PATH))

        for expected in REQUIRED_ROUTE_PATHS:
            self.assertIn(expected, routes)

    def test_route_module_does_not_import_forbidden_layers(self) -> None:
        imported = collect_imported_modules(parse_module(ROUTE_MODULE_PATH))

        for module in imported:
            for prefix in FORBIDDEN_IMPORT_PREFIXES:
                self.assertFalse(
                    module == prefix or module.startswith(prefix + "."),
                    f"backend.local must not import {module}",
                )

    def test_route_module_reuses_the_shared_helpers(self) -> None:
        tree = parse_module(ROUTE_MODULE_PATH)
        imported = {
            alias.name
            for node in ast.walk(tree)
            if isinstance(node, ast.ImportFrom) and node.module == "backend.local.local_import_helpers"
            for alias in node.names
        }

        self.assertIn("inspect_local_media_paths", imported)
        self.assertIn("resolve_optional_path", imported)

    def test_route_module_exposes_the_shared_hardlink_judgement(self) -> None:
        function = find_function(parse_module(ROUTE_MODULE_PATH), "can_hardlink")

        parameter_names = [argument.arg for argument in function.args.args]
        self.assertEqual(parameter_names, ["services", "path"])

    def test_locally_defined_request_models_match_the_contract(self) -> None:
        tree = parse_module(ROUTE_MODULE_PATH)
        expectations = {
            "InspectLocalPathsRequest": "source_paths",
            "RelinkExternalVideoRequest": "source_path",
            "RelinkSeriesFolderRequest": "directory",
        }

        for class_name, field_name in expectations.items():
            with self.subTest(model=class_name):
                model = find_class(tree, class_name)
                annotated = [node for node in model.body if isinstance(node, ast.AnnAssign)]
                self.assertEqual(len(annotated), 1)
                field = annotated[0]
                self.assertIsInstance(field.target, ast.Name)
                self.assertEqual(field.target.id, field_name)
                self.assertIsNotNone(field.value, "the single field must have a default")

    def test_relink_routes_accept_an_optional_body(self) -> None:
        tree = parse_module(ROUTE_MODULE_PATH)

        for function_name in ("relink_external_video", "relink_series_from_folder"):
            with self.subTest(function=function_name):
                function = find_function(tree, function_name)
                defaults = {
                    argument.arg: default
                    for argument, default in zip(function.args.args[-len(function.args.defaults):], function.args.defaults)
                }
                requests = []
                for index, default in defaults.items():
                    if index != "request":
                        continue
                    rendered = ast.unparse(default)
                    self.assertIn("Body", rendered)
                    self.assertIn("None", rendered)
                    requests.append(rendered)
                self.assertEqual(len(requests), 1, f"{function_name} must take a request body defaulting to None")

    def test_relink_routes_delegate_path_resolution_to_the_helper(self) -> None:
        tree = parse_module(ROUTE_MODULE_PATH)

        for function_name in ("relink_external_video", "relink_series_from_folder"):
            with self.subTest(function=function_name):
                function = find_function(tree, function_name)
                called = {
                    node.func.id
                    for node in ast.walk(function)
                    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
                }
                self.assertIn("resolve_optional_path", called)

    def test_inspect_paths_route_delegates_to_the_shared_helper(self) -> None:
        tree = parse_module(ROUTE_MODULE_PATH)
        functions = [
            node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in {"inspect_local_media_source_paths", "inspect_local_paths"}
        ]

        self.assertEqual(len(functions), 1)
        called = {
            node.func.id
            for node in ast.walk(functions[0])
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
        }
        self.assertIn("inspect_local_media_paths", called)


if __name__ == "__main__":
    unittest.main()
