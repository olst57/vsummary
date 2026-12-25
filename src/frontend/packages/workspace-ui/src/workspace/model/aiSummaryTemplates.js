/** Writing styles the AI summary can be generated in; ids are the backend's template names. */
export const AI_SUMMARY_TEMPLATES = [
  { id: "general", label: "通用概括", description: "结构清晰，重点详略兼顾", icon: "Sparkles" },
  { id: "minimal", label: "要点速览", description: "提炼核心结论，一眼扫完", icon: "Zap" },
  { id: "detailed", label: "深度详记", description: "完整保留论证、案例细节", icon: "BookOpen" },
  { id: "tutorial", label: "操作教程", description: "按步拆解前提、操作避坑", icon: "Wrench" },
  { id: "academic", label: "学术论文", description: "区分概念、方法与结论", icon: "GraduationCap" },
  { id: "life_journal", label: "生活随笔", description: "自然记录经历、观点启发", icon: "Feather" },
  { id: "task_oriented", label: "任务清单", description: "聚焦待办、决策与下一步", icon: "ListChecks" },
  { id: "meeting_minutes", label: "会议纪要", description: "按议题梳理结论与待办", icon: "Users" },
];

export function getAiSummaryTemplate(templateId) {
  return AI_SUMMARY_TEMPLATES.find((template) => template.id === templateId) ?? AI_SUMMARY_TEMPLATES[0];
}
