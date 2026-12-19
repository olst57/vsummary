// Dynamic-import target for WorkspaceChatPanel's lazily loaded markdown renderer.
// The package entry and reading-pane views statically import WorkspaceMarkdownMessage;
// importing this tiny module from the chat panel avoids Vite's static+dynamic import
// warning while keeping markdown/KaTeX code out of the initial bundle for hosts that
// resolve the package source.
export { WorkspaceMarkdownMessage } from "./WorkspaceMarkdownMessage";
