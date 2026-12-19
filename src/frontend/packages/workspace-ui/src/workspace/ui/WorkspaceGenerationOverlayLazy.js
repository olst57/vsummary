// Dynamic-import target for WorkspacePage's on-demand overlay.
// The package entry statically exports WorkspaceGenerationOverlay for hosts; importing this
// tiny module instead of the component directly keeps both imports from targeting the same
// module (Vite warns when a module is statically and dynamically imported) while preserving
// code-splitting for hosts that resolve the package source.
export { WorkspaceGenerationOverlay } from "./WorkspaceGenerationOverlay";
