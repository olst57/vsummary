import {createBrowserTransport,createWorkspaceApi,createScopedStorage} from '@alpha03123/vsummary-workspace-ui';
import {createLocalWorkspaceApi} from '../api/localWorkspaceApi';
import {createLocalWorkspaceEffects} from './model/LocalWorkspaceEffects';
import {createDesktopShellBridgeEffects} from './ui/DesktopShellBridgeEffects';
import {createLocalImportActions} from './model/localImportActions';
import {createWorkspaceSettingsActions} from './model/workspaceSettingsActions';
import {defaultLocalUiSettings} from './model/localUiSettings';
import {LocalSettingsPanel,LocalUsagePanel,LocalImportPanel} from './ui/LocalPanels';
import {LocalVersionBadge} from './ui/LocalVersionBadge';
import {LocalHealthBadge} from './ui/LocalHealthBadge';
import {LocalSetupBanner} from './ui/LocalSetupBanner';
import {ExampleCards} from '../examples/ExampleCards';

export function createLocalHost() {
  const coreApi=createWorkspaceApi(createBrowserTransport());
  const api=createLocalWorkspaceApi(coreApi);
  // Host actions are only built by the controller, one render after Effects mount,
  // so desktop-drag import callbacks read them through this late-bound ref.
  const actionsRef={current:null};
  const LocalEffects=createLocalWorkspaceEffects(api,coreApi);
  const DesktopEffects=createDesktopShellBridgeEffects({api,actionsRef});
  const Effects=({state,dispatch})=><><LocalEffects state={state} dispatch={dispatch}/><DesktopEffects state={state} dispatch={dispatch}/></>;
  return {
    api:coreApi,
    features:{liveLibrarySync:true},
    storage:createScopedStorage('vsummary:local-installation'),
    initialUi:defaultLocalUiSettings,
    Effects,
    panels:{Settings:LocalSettingsPanel,Usage:LocalUsagePanel,Import:LocalImportPanel},
    renderOnboardingExtra(controller){return <>
      <LocalSetupBanner state={controller.state} onOpenSetup={(tab='setup')=>controller.onOpenSettingsPanel(tab)}/>
      <ExampleCards/>
    </>;},
    createActions(context){
      const hostActions={
        ...createWorkspaceSettingsActions({...context,api}),
        ...createLocalImportActions({...context,api}),
      };
      actionsRef.current={...context.actions,...hostActions};
      return hostActions;
    },
    renderToolbar(controller){return (
      <div className="flex items-center gap-1.5 sm:gap-2">
        <LocalHealthBadge state={controller.state} onOpenSetup={()=>controller.onOpenSettingsPanel('setup')}/>
        <span className="hidden sm:inline-flex">
          <LocalVersionBadge api={api} onOpenUpdate={()=>controller.onOpenSettingsPanel('update')}/>
        </span>
      </div>
    );},
  };
}
