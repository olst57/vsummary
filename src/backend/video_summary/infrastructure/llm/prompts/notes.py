"""AI 视频笔记提示词与风格预设。

为 8 套风格提供各自独立的详略密度、章节版式、表达口吻与大纲重组策略，
同时保留统一的反臆造、去噪、内联溯源引用（`[[REF:...]]` / `[[VREF:...]]`）
与自动配图（`[[IMG:...]]`）协议，避免通用“记录全面”条款与精简/任务/纪要等
风格指令互相冲突。
"""

from __future__ import annotations

from backend.video_summary.library.models import VideoAiNoteVisualContextDTO
from backend.shared.llm.output_language import build_output_language_rule


# 笔记风格预设：`label` 为界面展示名，`instruction` 为该风格的写作定位，
# 其余字段分别控制详略密度、版式结构、语言口吻、大纲使用方式与引用数量范围。
# key 是对外契约值（见 `api.schemas.contracts.AiNoteTemplate`），不要随意改动。
NOTE_TEMPLATES: dict[str, dict[str, object]] = {
    "general": {
        "label": "通用概括",
        "instruction": (
            "结构清晰、重点突出：按视频自身的脉络分章节，"
            "每个主题写清在讨论什么、得出的结论是什么，并保留必要的细节和例子，便于日后复习。"
        ),
        "depth_rule": (
            "详略得当：覆盖视频全部核心主题，兼顾结论与支撑论据，"
            "保留关键事实、数字、术语与代表性案例，避免冗长复述或只剩空洞提纲。"
        ),
        "structure_rule": (
            "开头用 2–3 句简明导语点明视频主题与主结论，随后按视频脉络用 `## 1. 结论式标题` 分节，"
            "每节结合精炼段落与要点列表展开；作者的精彩原话可用 `>` 引用块保留。"
        ),
        "tone_rule": "使用清晰、完整的书面表达，术语首次出现给出原文叫法，公式用 LaTeX 表达，避免口语碎句。",
        "follow_outline": True,
        "citation_range": "3 到 20",
    },
    "minimal": {
        "label": "要点速览",
        "instruction": "极致精简：只保留核心结论、关键事实和必要动作，紧凑到 30 秒内可以一眼扫完。",
        "depth_rule": (
            "高密度压缩：主动删去背景铺垫、过渡故事、重复举例与次要细节；"
            "全文控制在 300–600 字（英文 180–350 词）左右，最多 3–5 个小节，每节不超过 4 条要点，每条要点 1 句话讲清。"
        ),
        "structure_rule": (
            "按重要度而非视频时间顺序重组版式：\n"
            "  - `## 1. 核心结论`（1–2 句直接给出最终答案或核心观点）\n"
            "  - `## 2. 关键要点`（高信息量短列表，加粗每条关键词）\n"
            "  - `## 3. 关键数据与行动建议`（仅保留视频中明确出现的硬数据、边界条件或可执行建议；没有则省略本节）"
        ),
        "tone_rule": "采用干脆利落的短句与要点，杜绝长段落和铺陈修辞，一眼可抓重点。",
        "follow_outline": False,
        "citation_range": "3 到 8",
    },
    "detailed": {
        "label": "深度详记",
        "instruction": "完整详实：系统记录每个主题的论述链条、案例细节、数据、步骤与边界，不遗漏关键信息。",
        "depth_rule": (
            "全面深入：把视频讲到的实质内容写全写透，包括背景动机、推理过程、正反对比、"
            "具体例子、关键数字、术语解释、代码/公式/参数与问答补充；不要为了简短而删减论据或只留骨架。"
        ),
        "structure_rule": (
            "按视频逻辑深入拆解，支持 `## 1. 结论式标题` 与 `### 子主题` 两级结构；"
            "每个主题尽量讲清「问题/背景 → 论证与案例 → 结论与边界」，对比信息或参数清单可用 Markdown 表格整理，"
            "作者的精彩原话用 `>` 引用块原样保留。"
        ),
        "tone_rule": "表达严谨、自洽、信息完整，术语首次出现给出原文叫法，公式用 LaTeX 表达，确保未看原视频也能读懂全貌。",
        "follow_outline": True,
        "citation_range": "6 到 20",
    },
    "tutorial": {
        "label": "操作教程",
        "instruction": "面向实操复现：按操作先后顺序整理，写清目标、前提、具体步骤、关键参数、预期结果与避坑边界。",
        "depth_rule": (
            "聚焦可复现步骤：完整保留环境要求、版本/依赖、具体命令、配置路径、操作顺序、验证结果与排错要点；"
            "与实操无关的背景闲聊与宏观感慨高度压缩。若视频偏原理讲解而非纯操作，则按「核心机制 → 实践落地步骤 → 使用边界」组织，严禁杜撰不存在的命令。"
        ),
        "structure_rule": (
            "按实操工作流重组为以下结构：\n"
            "  - `## 1. 目标与前置准备`（要达成的效果、所需环境/工具/前提；仅写视频确认的内容）\n"
            "  - `## 2. 分步操作指南`（按严格先后顺序以有序步骤展开，每步写清「操作动作 → 关键参数/命令 → 预期结果」，命令/代码使用代码块）\n"
            "  - `## 3. 验证方式与避坑边界`（验收标准、常见错误、注意事项与限制；视频未提及则省略）"
        ),
        "tone_rule": "祈使句与动词开头为主，步骤边界清晰、参数精确，可直接照着执行。",
        "follow_outline": False,
        "citation_range": "3 到 16",
    },
    "academic": {
        "label": "学术论文",
        "instruction": "客观严谨：以学术文献笔记结构清晰区分核心命题、概念定义、方法论、论据与局限性。",
        "depth_rule": (
            "注重逻辑严密与概念准确：明确区分「核心命题 / 概念界定 / 机制或方法 / 实证或案例证据 / 局限与结论」，"
            "保留关键数据、对比实验或历史演进脉络，剥离主观煽情与口语渲染。"
        ),
        "structure_rule": (
            "按学术分析框架重组：\n"
            "  - `## 1. 摘要与核心命题`（研究/讨论对象、核心问题与主要论点）\n"
            "  - `## 2. 核心概念与背景脉络`（关键术语界定及原文叫法、既有问题或对照框架）\n"
            "  - `## 3. 论证机制与关键证据`（分点剖析推理路径、方法对比或实证案例，必要时用 Markdown 表格对照）\n"
            "  - `## 4. 结论、边界与启示`（区分已证实结论与适用范围/局限）"
        ),
        "tone_rule": "采用客观、克制的第三人称学术书面语，术语首次出现标注原文，公式统一使用 LaTeX，避免感叹号与口语化评价。",
        "follow_outline": False,
        "citation_range": "4 到 20",
    },
    "life_journal": {
        "label": "生活随笔",
        "instruction": "自然亲切：记录视频中的真实经历、生活观察、转折片段与可借鉴的做法，不添加视频之外的感受。",
        "depth_rule": (
            "聚焦真实故事与体验启发：保留有画面感的具体场景、人物经历、观点转折与打动人的原话，"
            "弱化机械的条条框框和硬邦邦的术语堆砌；严守事实边界，不脑补视频未表达的情绪或个人经历。"
        ),
        "structure_rule": (
            "以自然流畅的散文段落为主，避免满篇干瘪的多级清单：\n"
            "  - 开篇短段交代这件事或观察的缘起\n"
            "  - 2–4 个带温度的小节（`## 1. ...`），娓娓道来关键场景、细节与思考，原话亮点用 `>` 引用块点缀\n"
            "  - 结尾单列一节提炼 2–4 条「值得带走的启发或可尝试的做法」"
        ),
        "tone_rule": "口吻温和、平实、有阅读节奏感，避免说教感、公文腔或生硬列表化。",
        "follow_outline": True,
        "citation_range": "3 到 15",
    },
    "task_oriented": {
        "label": "任务清单",
        "instruction": "面向执行落地：突出核心问题、已定决策、可勾选待办与下一步；没有依据时绝不虚构负责人或截止时间。",
        "depth_rule": (
            "一切服务于行动落地：高度压缩纯科普/纯背景铺垫，优先提取待解决的问题、明确结论、可执行动作、"
            "先后依赖与风险边界；负责人、截止时间等字段仅在视频明确提及时标注，绝不臆造。"
        ),
        "structure_rule": (
            "按执行看板结构重组：\n"
            "  - `## 1. 问题与目标`（1–3 条说明要解决的核心问题与预期目标）\n"
            "  - `## 2. 关键结论与决策`（视频中明确给出的判断或选型结论）\n"
            "  - `## 3. 行动清单`（必须使用 Markdown 复选框 `- [ ] 动词开头的具体行动项`，可按优先级或阶段分组）\n"
            "  - `## 4. 风险、依赖与待确认项`（前置条件、潜在坑点或未决问题；视频未涉及则省略）"
        ),
        "tone_rule": "简洁、指令明确、以动词开头，确保每条清单都能直接勾选或执行。",
        "follow_outline": False,
        "citation_range": "3 到 14",
    },
    "meeting_minutes": {
        "label": "会议纪要",
        "instruction": "议题归档：按议题梳理讨论要点、各方观点、达成结论、后续待办与待确认项；没有依据时不补写负责人或时间。",
        "depth_rule": (
            "客观归档讨论全貌：剥离寒暄与重复发言，清晰区分「提出的观点/分歧」「最终达成的结论」与「后续待办」；"
            "参会角色、负责人与截止时间仅在视频明确提到时记录，绝不补写或推测。"
        ),
        "structure_rule": (
            "按标准纪要结构重组：\n"
            "  - `## 1. 讨论概览`（核心议题与主要结论摘要；仅记录视频明确提及的参与方或背景）\n"
            "  - `## 2. 分议题讨论与结论`（按议题分 `### 议题一：...`，每项写清「讨论要点 / 观点分歧」与「结论或共识」）\n"
            "  - `## 3. 后续行动（Follow-ups）`（列出明确的下一步动作与跟进方向；无明确行动项则写明暂无或省略）\n"
            "  - `## 4. 遗留与待确认事项`（尚未达成一致或需后续核实的问题；无则省略）"
        ),
        "tone_rule": "中立、客观、归属清晰，避免情绪化修饰，严格区分“讨论观点”与“最终结论”。",
        "follow_outline": False,
        "citation_range": "3 到 16",
    },
}

DEFAULT_NOTE_TEMPLATE = "general"


def build_ai_note_prompt(
    *,
    title: str,
    transcript_text: str,
    template: str = DEFAULT_NOTE_TEMPLATE,
    summary_text: str = "",
    outline_text: str = "",
    visual_context: VideoAiNoteVisualContextDTO | None = None,
    note_visual_mode: str = "off",
    note_max_images: int = 10,
    output_language: str = "auto",
    structured_json: bool = False,
) -> str:
    """构建直接生成 AI 笔记时使用的提示词。

    Args:
        title: 视频标题。
        transcript_text: 已按「时间 - 内容」拼好的转写全文。
        template: 笔记风格 key，未知 key 回退到通用。
        summary_text: 可选的整体概况，仅作辅助参考。
        outline_text: 可选参考大纲（通常来自已有概况的章节标题与起始时间），
            用于让笔记沿用既有章节结构并获得准确时间点。

    Returns:
        可直接作为单轮 user 消息发送的提示词文本。
    """
    resolved_template = NOTE_TEMPLATES.get(template, NOTE_TEMPLATES[DEFAULT_NOTE_TEMPLATE])
    follow_outline = bool(resolved_template.get("follow_outline", True))
    citation_range = str(resolved_template.get("citation_range", "3 到 20"))
    summary_section = (
        f"\n已有概况（仅作辅助，仍以转写为准）：\n{summary_text.strip()}\n" if summary_text.strip() else ""
    )
    if outline_text.strip():
        outline_guidance = (
            "章节划分可以参考它，大纲没覆盖到的内容另起章节补充，不要遗漏；"
            "单纯致谢、求关注一类的片尾章节可以省略。\n"
            if follow_outline
            else (
                "仅作主题覆盖核对参考，**不要照搬其时间线章节结构**，"
                "请严格按上方「版式与结构」重新组织内容；单纯致谢、求关注等片尾内容省略。\n"
            )
        )
        outline_section = f"\n参考大纲（来自该视频已有的概况）：\n{outline_text.strip()}\n{outline_guidance}"
    else:
        outline_section = ""
    visual_section = _build_visual_section(visual_context, note_visual_mode, note_max_images)
    has_visual_frames = bool(
        visual_context is not None and visual_context.frames and visual_context.evidence_timestamps
    )
    if structured_json:
        format_instruction = (
            "- 将完整 Markdown 正文填入 JSON 的 markdown 字段：首行 `# 标题` 后必须写出分章节的完整正文段落"
            "（JSON 字符串内使用 \\n 换行），不能只写标题行，不要用代码块包裹。\n"
        )
        citation_instruction = ""
    else:
        format_instruction = (
            "- 直接输出最终原生 Markdown 正文，不要把整篇笔记包在 ```markdown 代码块围栏里，"
            "也不要加开场白、结束语或 JSON 外壳；首行 `# 标题` 之后使用空行分隔，写出完整分章节正文内容。\n"
        )
        visual_citation_hint = (
            "若某句事实来自随附九宫格视频画面，则在句末写 `[[VREF:帧时间]]`（帧时间直接从下方给出的真实帧时间列表中复制），"
            "并在整篇正文末尾另起一行输出 `<!-- visual_evidence -->`，其下每行按 `- [帧时间] 简短画面事实` 列出确实从画面确认的证据。"
            if has_visual_frames
            else ""
        )
        citation_instruction = (
            f"- 溯源引用（内联标记，由系统自动编号）：为 {citation_range} 条需要追溯的关键事实、步骤、数字、直接表述"
            "在对应句末写完整标记 `[[REF:行号]]`（例如 `[[REF:S12]]`，行号直接取转写每行开头的 `S1`、`S2`…；"
            "**不要省略 `REF:` 写成 `[[S12]]`**，每句最多 1 条引用，不要连续堆叠多个标记；"
            "请尽量均匀分布到全文各章节，不要把引用堆在开头几节，也不要每一句都引用，"
            "更**不要自己手写 `[1]`、`[2]` 等数字角标**，系统会自动去重并按顺序编号）。"
            f"{visual_citation_hint}\n"
        )
    transcript_header = (
        "视频转写（格式：[行号 | 开始秒-结束秒] 内容）："
        if not structured_json
        else "视频转写（格式：时间 - 内容）："
    )
    return (
        "你是专业的视频内容整理助手，请严格遵循下方指定的「概括风格」将视频转写整理为高质量 Markdown 文档。\n\n"
        f"视频标题：{title}\n"
        f"概括风格：{resolved_template['label']}。{resolved_template['instruction']}\n\n"
        "风格写作规范（最高优先级）：\n"
        f"1. 详略与密度：{resolved_template['depth_rule']}\n"
        f"2. 版式与结构：{resolved_template['structure_rule']}\n"
        f"3. 表达与口吻：{resolved_template['tone_rule']}\n\n"
        "通用事实与去噪底线：\n"
        "1. 以视频为准，绝不编造视频未提及的事实、数据、产品、负责人、截止时间或主观感受。\n"
        "2. 去掉无关内容：寒暄、广告、片头片尾和订阅引导不必写进正文。\n"
        "3. 不要讨论转写本身的质量问题（比如听不清、未可确证、原文如此）；术语听不准按上下文采用最可能的标准写法，"
        "但产品名和工具名无法确认时改用通称（例如「AI 知识库工具」），不要列举视频未提到的具体产品。\n\n"
        "输出要求：\n"
        "- 第一行用一级标题起名，格式 `# 标题`：概括视频主题、不超过 20 字（英文不超过 10 个单词），"
        "不要照抄视频标题，不要用感叹号、营销词或活动标签。\n"
        f"{format_instruction}"
        f"{citation_instruction}"
        "- 编号标题统一写成 `## 1. 标题`；如需加粗编号，写成 `1\\. **内容**`，避免被渲染成有序列表。\n"
        f"{summary_section}{outline_section}{visual_section}\n{transcript_header}\n---\n{transcript_text.strip()}\n---"
        + build_output_language_rule(output_language)
    )


def _build_visual_section(
    visual_context: VideoAiNoteVisualContextDTO | None,
    note_visual_mode: str,
    note_max_images: int,
) -> str:
    if visual_context is None:
        return ""
    lines: list[str] = []
    if visual_context.evidence_text.strip():
        lines.extend(["\n已验证画面证据（可作为画面事实的依据）：", visual_context.evidence_text.strip()])
    if visual_context.frames:
        lines.append("\n本消息附有视频帧池九宫格图，可用于核验正文中的画面事实；不要把未附图的新插图当作事实依据。")
    if visual_context.evidence_timestamps:
        lines.append(
            "画面引用 `[[VREF:帧时间]]` 与文末 `<!-- visual_evidence -->` 的帧时间只能从以下真实帧时间中选择："
            + ", ".join(f"{value:.3f}" for value in visual_context.evidence_timestamps)
        )
    if note_visual_mode == "screenshots":
        lines.append(
            "\n自动配图已启用：根据内容需要自行选择插图位置和数量。"
            f"图片总数不得超过 {note_max_images} 张。"
            "代码演示、架构图、流程图、界面操作或前后对比等画面可作为插图。"
            "图片标记必须单独成行，格式为 [[IMG:秒数]]（例如 [[IMG:51.0]]，直接取转写里 `|` 后的真实起始秒数）；"
            "选择转写中真实、能代表所在章节的不同时间点。图片会在保存时由系统抽取；"
            "不要描述这张新图片的内容，也不要写“如下图所示”。"
        )
    else:
        lines.append("\n自动配图未启用：不要输出 [[IMG:...]] 标记。")
    return "\n".join(lines) + "\n"
