; VSummary Windows Modular Offline Installer (Inno Setup 6 Template)
;
; Usage (with Inno Setup ISCC.exe):
;   iscc /DAppVersion=0.7.0 ^
;        /DAddonVersion=1.0.0 ^
;        /DLitePackDir="D:\AiWork\Orca\vsummary\temp\packs\vsummary-lite-cloud-v0.7.0" ^
;        /DAddonsStageDir="D:\AiWork\Orca\vsummary\temp\addon-stage-1.0.0" ^
;        /DPythonAbi="cp311-win_amd64" ^
;        scripts\package\installer.iss.tpl
;
; Design:
; - Core Cloud-Lite application is always installed (required).
; - Optional local inference add-ons are selectable as mutually-exclusive radio groups
;   for RAG (CPU vs NVIDIA CUDA 12) and ASR (CPU vs NVIDIA CUDA 12), installed directly
;   into `{app}\runtime\addons\{#PythonAbi}\<addon_id>\` with a generated `installed.json`.

#ifndef AppVersion
  #define AppVersion "0.7.0"
#endif
#ifndef AddonVersion
  #define AddonVersion "1.0.0"
#endif
#ifndef PythonAbi
  #define PythonAbi "cp311-win_amd64"
#endif
#ifndef LitePackDir
  #define LitePackDir "..\..\temp\packs\vsummary-lite-cloud-v0.7.0"
#endif
#ifndef AddonsStageDir
  #define AddonsStageDir "..\..\temp\addon-stage-1.0.0"
#endif

[Setup]
AppId={{8D6B7D54-4B2E-4E2F-9F1A-2B9E6D8C0A11}
AppName=VSummary
AppVersion={#AppVersion}
AppPublisher=VSummary
DefaultDirName={autopf}\VSummary
DefaultGroupName=VSummary
AllowNoIcons=yes
OutputDir=..\..\temp\packs\installers
OutputBaseFilename=VSummary-Setup-v{#AppVersion}-win64
Compression=lzma2/normal
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
WizardStyle=modern

[Languages]
Name: "chinesesimplified"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[Types]
Name: "cloud"; Description: "云端轻量版（仅核心程序，最小体积）"
Name: "cpu"; Description: "本地 CPU 离线版（核心 + 本地 CPU 检索与转写）"
Name: "gpu"; Description: "本地 NVIDIA GPU 加速版（核心 + CUDA 12 检索与转写）"
Name: "custom"; Description: "自定义安装组件"; Flags: iscustom

[Components]
Name: "core"; Description: "VSummary 核心程序（必选，含桌面壳、MySQL、云端 API）"; Types: cloud cpu gpu custom; Flags: fixed
Name: "rag"; Description: "本地知识检索运行时（FastEmbed + BGE 重排）"; Types: cpu gpu custom
Name: "rag\cpu"; Description: "CPU 版（免显卡，约 13 MB）"; Types: cpu; Flags: exclusive
Name: "rag\gpu"; Description: "NVIDIA GPU CUDA 12 加速版（需 N 卡驱动 >= 525.60）"; Types: gpu; Flags: exclusive
Name: "asr"; Description: "本地语音转写运行时（Faster-Whisper）"; Types: cpu gpu custom
Name: "asr\cpu"; Description: "CPU 版（任意 CPU 可用，约 90 MB）"; Types: cpu; Flags: exclusive
Name: "asr\gpu"; Description: "NVIDIA GPU CUDA 12 加速版（需 N 卡驱动 >= 525.60）"; Types: gpu; Flags: exclusive

[Files]
Source: "{#LitePackDir}\*"; DestDir: "{app}"; Components: core; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#AddonsStageDir}\rag-cpu\*"; DestDir: "{app}\runtime\addons\{#PythonAbi}\rag-cpu"; Components: rag\cpu; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#AddonsStageDir}\rag-gpu-cu12\*"; DestDir: "{app}\runtime\addons\{#PythonAbi}\rag-gpu-cu12"; Components: rag\gpu; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#AddonsStageDir}\asr-cpu\*"; DestDir: "{app}\runtime\addons\{#PythonAbi}\asr-cpu"; Components: asr\cpu; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#AddonsStageDir}\asr-gpu-cu12\*"; DestDir: "{app}\runtime\addons\{#PythonAbi}\asr-gpu-cu12"; Components: asr\gpu; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\VSummary"; Filename: "{app}\VSummary.exe"
Name: "{autodesktop}\VSummary"; Filename: "{app}\VSummary.exe"; Tasks: desktopicon

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "附加任务:"

[Run]
Filename: "{app}\VSummary.exe"; Description: "立即启动 VSummary"; Flags: nowait postinstall skipifsilent

[Code]
procedure RemoveUnselectedAddons(const AbiDir: String);
begin
  if not WizardIsComponentSelected('rag\cpu') then
    DelTree(AbiDir + '\rag-cpu', True, True, True);
  if not WizardIsComponentSelected('rag\gpu') then
    DelTree(AbiDir + '\rag-gpu-cu12', True, True, True);
  if not WizardIsComponentSelected('asr\cpu') then
    DelTree(AbiDir + '\asr-cpu', True, True, True);
  if not WizardIsComponentSelected('asr\gpu') then
    DelTree(AbiDir + '\asr-gpu-cu12', True, True, True);
end;

procedure WriteBundledAddonsManifest();
var
  ManifestPath, Entries, Sep: String;
  AbiDir: String;
begin
  AbiDir := ExpandConstant('{app}\runtime\addons\{#PythonAbi}');
  RemoveUnselectedAddons(AbiDir);
  Entries := '';
  Sep := '';
  if WizardIsComponentSelected('rag\cpu') then begin
    Entries := Entries + Sep + '    "rag-cpu": {"id": "rag-cpu", "version": "{#AddonVersion}", "accelerator": "cpu", "provides": ["fastembed", "onnxruntime"], "conflicts": ["rag-gpu-cu12"]}';
    Sep := ','#13#10;
  end;
  if WizardIsComponentSelected('rag\gpu') then begin
    Entries := Entries + Sep + '    "rag-gpu-cu12": {"id": "rag-gpu-cu12", "version": "{#AddonVersion}", "accelerator": "nvidia", "provides": ["fastembed", "onnxruntime", "nvidia.cublas", "nvidia.cudnn", "nvidia.cufft", "nvidia.curand", "nvidia.cuda_nvrtc"], "conflicts": ["rag-cpu"]}';
    Sep := ','#13#10;
  end;
  if WizardIsComponentSelected('asr\cpu') then begin
    Entries := Entries + Sep + '    "asr-cpu": {"id": "asr-cpu", "version": "{#AddonVersion}", "accelerator": "cpu", "provides": ["faster_whisper", "ctranslate2", "av"], "conflicts": ["asr-gpu-cu12"]}';
    Sep := ','#13#10;
  end;
  if WizardIsComponentSelected('asr\gpu') then begin
    Entries := Entries + Sep + '    "asr-gpu-cu12": {"id": "asr-gpu-cu12", "version": "{#AddonVersion}", "accelerator": "nvidia", "provides": ["faster_whisper", "ctranslate2", "av", "nvidia.cublas", "nvidia.cudnn"], "conflicts": ["asr-cpu"]}';
    Sep := ','#13#10;
  end;
  ForceDirectories(AbiDir);
  ManifestPath := AbiDir + '\installed.json';
  if Entries <> '' then begin
    SaveStringToFile(
      ManifestPath,
      '{'#13#10 +
      '  "schema_version": 1,'#13#10 +
      '  "python_abi": "{#PythonAbi}",'#13#10 +
      '  "addons": {'#13#10 + Entries + #13#10'  },'#13#10 +
      '  "pending_delete": []'#13#10 +
      '}'#13#10,
      False
    );
  end else begin
    SaveStringToFile(
      ManifestPath,
      '{'#13#10 +
      '  "schema_version": 1,'#13#10 +
      '  "python_abi": "{#PythonAbi}",'#13#10 +
      '  "addons": {},'#13#10 +
      '  "pending_delete": []'#13#10 +
      '}'#13#10,
      False
    );
  end;
end;

procedure ConfigureBundledSettings();
var
  PythonExe, SettingsPath, Selected, ScriptPath, ScriptContent: String;
  ResultCode: Integer;
begin
  Selected := '';
  if WizardIsComponentSelected('asr\gpu') then
    Selected := Selected + 'asr-gpu-cu12,'
  else if WizardIsComponentSelected('asr\cpu') then
    Selected := Selected + 'asr-cpu,';
  if WizardIsComponentSelected('rag\gpu') then
    Selected := Selected + 'rag-gpu-cu12,'
  else if WizardIsComponentSelected('rag\cpu') then
    Selected := Selected + 'rag-cpu,';
  if Selected = '' then
    Exit;

  PythonExe := ExpandConstant('{app}\runtime\python.exe');
  SettingsPath := ExpandConstant('{app}\config\settings.toml');
  if (not FileExists(PythonExe)) or (not FileExists(SettingsPath)) then
    Exit;

  ScriptPath := ExpandConstant('{tmp}\vsummary_tune_settings.py');
  ScriptContent :=
    'from dataclasses import replace'#13#10 +
    'from pathlib import Path'#13#10 +
    'import sys'#13#10 +
    'root = Path(sys.argv[1])'#13#10 +
    'selected = {x for x in sys.argv[2].split(",") if x}'#13#10 +
    'sys.path.insert(0, str(root / "src"))'#13#10 +
    'from backend.video_summary.infrastructure.config.settings import DEFAULT_AGENT_RETRIEVAL_EMBEDDING_MODEL, load_settings, save_settings'#13#10 +
    'cfg_path = root / "config" / "settings.toml"'#13#10 +
    'cfg = load_settings(cfg_path, root)'#13#10 +
    'asr_provider = cfg.asr.provider'#13#10 +
    'fw_device = cfg.asr.faster_whisper.device'#13#10 +
    'fw_compute = cfg.asr.faster_whisper.compute_type'#13#10 +
    'if "asr-gpu-cu12" in selected:'#13#10 +
    '    asr_provider, fw_device, fw_compute = "faster_whisper", "gpu", "float16"'#13#10 +
    'elif "asr-cpu" in selected:'#13#10 +
    '    asr_provider, fw_device, fw_compute = "faster_whisper", "cpu", "int8"'#13#10 +
    'rag_provider = cfg.agent_retrieval.embedding_provider'#13#10 +
    'rag_model = cfg.agent_retrieval.embedding_model'#13#10 +
    'rag_device = cfg.agent_retrieval.embedding_device'#13#10 +
    'if "rag-gpu-cu12" in selected:'#13#10 +
    '    rag_provider, rag_model, rag_device = "fastembed", DEFAULT_AGENT_RETRIEVAL_EMBEDDING_MODEL, "gpu"'#13#10 +
    'elif "rag-cpu" in selected:'#13#10 +
    '    rag_provider, rag_model, rag_device = "fastembed", DEFAULT_AGENT_RETRIEVAL_EMBEDDING_MODEL, "cpu"'#13#10 +
    'updated = replace('#13#10 +
    '    cfg,'#13#10 +
    '    asr=replace(cfg.asr, provider=asr_provider, faster_whisper=replace(cfg.asr.faster_whisper, device=fw_device, compute_type=fw_compute)),'#13#10 +
    '    agent_retrieval=replace(cfg.agent_retrieval, embedding_provider=rag_provider, embedding_model=rag_model, embedding_device=rag_device),'#13#10 +
    ')'#13#10 +
    'save_settings(cfg_path, updated)'#13#10;
  if SaveStringToFile(ScriptPath, ScriptContent, False) then begin
    Exec(
      PythonExe,
      '"' + ScriptPath + '" "' + ExpandConstant('{app}') + '" "' + Selected + '"',
      ExpandConstant('{app}'),
      SW_HIDE,
      ewWaitUntilTerminated,
      ResultCode
    );
    DeleteFile(ScriptPath);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then begin
    WriteBundledAddonsManifest();
    ConfigureBundledSettings();
  end;
end;
