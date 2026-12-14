; VSummary Windows Modular Offline Installer (Inno Setup 6 Template)
;
; Usage (with Inno Setup ISCC.exe):
;   iscc /DAppVersion=0.7.0 ^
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
procedure WriteBundledAddonsManifest();
var
  ManifestPath, Entries, Sep: String;
  AbiDir: String;
begin
  AbiDir := ExpandConstant('{app}\runtime\addons\{#PythonAbi}');
  Entries := '';
  Sep := '';
  if WizardIsComponentSelected('rag\cpu') then begin
    Entries := Entries + Sep + '    "rag-cpu": {"id": "rag-cpu", "version": "1.0.0", "accelerator": "cpu", "provides": ["fastembed", "onnxruntime"], "conflicts": ["rag-gpu-cu12"]}';
    Sep := ','#13#10;
  end;
  if WizardIsComponentSelected('rag\gpu') then begin
    Entries := Entries + Sep + '    "rag-gpu-cu12": {"id": "rag-gpu-cu12", "version": "1.0.0", "accelerator": "nvidia", "provides": ["fastembed", "onnxruntime", "nvidia.cublas", "nvidia.cudnn", "nvidia.cufft", "nvidia.curand", "nvidia.cuda_nvrtc"], "conflicts": ["rag-cpu"]}';
    Sep := ','#13#10;
  end;
  if WizardIsComponentSelected('asr\cpu') then begin
    Entries := Entries + Sep + '    "asr-cpu": {"id": "asr-cpu", "version": "1.0.0", "accelerator": "cpu", "provides": ["faster_whisper", "ctranslate2", "av"], "conflicts": ["asr-gpu-cu12"]}';
    Sep := ','#13#10;
  end;
  if WizardIsComponentSelected('asr\gpu') then begin
    Entries := Entries + Sep + '    "asr-gpu-cu12": {"id": "asr-gpu-cu12", "version": "1.0.0", "accelerator": "nvidia", "provides": ["faster_whisper", "ctranslate2", "av", "nvidia.cublas", "nvidia.cudnn"], "conflicts": ["asr-cpu"]}';
    Sep := ','#13#10;
  end;
  if Entries <> '' then begin
    ForceDirectories(AbiDir);
    ManifestPath := AbiDir + '\installed.json';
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
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then begin
    WriteBundledAddonsManifest();
  end;
end;
