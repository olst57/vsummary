import { ApplicationUpdatePanel } from "../ApplicationUpdatePanel";
import { WorkspaceLegacyMigrationPanel } from "../WorkspaceLegacyMigrationPanel";

export function SystemTab({
  applicationUpdate,
  onCheckUpdate,
  onRequestUpdateConfirm,
  onSelectLegacyMigrationSource,
  onInspectLegacyMigration,
  onCreateLegacyMigrationRun,
  onStartLegacyMigrationRun,
  onLoadLegacyMigrationRun,
  onLoadLatestLegacyMigrationRun,
  onCancelLegacyMigrationRun,
}) {
  return (
    <>
      <ApplicationUpdatePanel
        update={applicationUpdate}
        onCheck={() => void onCheckUpdate?.()}
        onConfirm={onRequestUpdateConfirm}
      />

      <WorkspaceLegacyMigrationPanel
        onSelectSource={onSelectLegacyMigrationSource}
        onInspect={onInspectLegacyMigration}
        onCreateRun={onCreateLegacyMigrationRun}
        onStartRun={onStartLegacyMigrationRun}
        onLoadRun={onLoadLegacyMigrationRun}
        onLoadLatestRun={onLoadLatestLegacyMigrationRun}
        onCancelRun={onCancelLegacyMigrationRun}
      />
    </>
  );
}
