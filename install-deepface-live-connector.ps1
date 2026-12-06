param(
    [string]$InstallRoot = 'C:\DeepFaceLive\DeepFaceLive_DirectX12'
)

$ErrorActionPreference = 'Stop'

$appFile = Join-Path $InstallRoot '_internal\DeepFaceLive\apps\DeepFaceLive\DeepFaceLiveApp.py'
$bridgeSource = Join-Path $PSScriptRoot 'deepface_live_bridge.py'
$bridgeTarget = Join-Path $InstallRoot '_internal\DeepFaceLive\apps\DeepFaceLive\deepface_live_bridge.py'
$relaySource = Join-Path $PSScriptRoot 'deepface_live_relay.js'
$relayTarget = Join-Path $InstallRoot '_internal\DeepFaceLive\apps\DeepFaceLive\deepface_live_relay.js'

if (-not (Test-Path -LiteralPath $appFile -PathType Leaf)) {
    throw "DeepFaceLiveApp.py introuvable dans '$InstallRoot'."
}
if (-not (Test-Path -LiteralPath $bridgeSource -PathType Leaf)) {
    throw "Le module Griffon '$bridgeSource' est introuvable."
}
if (-not (Test-Path -LiteralPath $relaySource -PathType Leaf)) {
    throw "Le relais Griffon '$relaySource' est introuvable."
}

$content = [System.IO.File]::ReadAllText($appFile)
$originalContent = $content
$patched = $content.Contains('from .deepface_live_bridge import GriffonBridge')

if (-not $patched) {
    $backendImport = 'from . import backend'
    if (-not $content.Contains($backendImport)) {
        throw 'La version de DeepFaceLive ne correspond pas au point d’intégration attendu.'
    }
    $content = $content.Replace(
        $backendImport,
        "$backendImport`r`nfrom modelhub import DFLive`r`nfrom .deepface_live_bridge import GriffonBridge"
    )

    $faceSwapperPattern = '(?m)^        face_swapper\s*=\s*self\.face_swapper\s*=\s*backend\.FaceSwapper.*$'
    $faceSwapperMatches = [regex]::Matches($content, $faceSwapperPattern)
    if ($faceSwapperMatches.Count -ne 1) {
        throw 'Impossible de repérer de façon unique le module Face Swapper.'
    }
    $faceSwapperLine = $faceSwapperMatches[0].Value
    $faceSwapperReplacement = @"
$faceSwapperLine
        self.griffon_bridge = None
        try:
            self.griffon_bridge = GriffonBridge(
                dfm_models_path,
                DFLive.get_available_models_info(dfm_models_path),
                self.face_swapper.get_control_sheet().model,
                userdata_path=userdata_path,
                start_relay=True)
        except (OSError, ValueError) as error:
            print(f'Griffon Arcade local connector unavailable: {error}')
"@
    $content = $content.Replace($faceSwapperLine, $faceSwapperReplacement.TrimEnd("`r", "`n"))

    $timerPattern = '(?m)^    def _on_timer_5ms\(self\):\r?\n        self\._process_messages\(\)$'
    $timerReplacement = "    def _on_timer_5ms(self):`r`n        self._process_messages()`r`n        if self.griffon_bridge is not None:`r`n            self.griffon_bridge.process_pending()"
    $timerMatches = [regex]::Matches($content, $timerPattern)
    if ($timerMatches.Count -ne 1) {
        throw 'Impossible de repérer de façon unique la boucle de messages de DeepFaceLive.'
    }
    $content = [regex]::Replace($content, $timerPattern, [System.Text.RegularExpressions.MatchEvaluator]{ param($match) $timerReplacement }, 1)

    $finalizePattern = '(?m)^    def finalize\(self\):\r?\n        # Gracefully stop the backend'
    $finalizeReplacement = "    def finalize(self):`r`n        if self.griffon_bridge is not None:`r`n            self.griffon_bridge.stop()`r`n        # Gracefully stop the backend"
    $finalizeMatches = [regex]::Matches($content, $finalizePattern)
    if ($finalizeMatches.Count -ne 1) {
        throw 'Impossible de repérer de façon unique l’arrêt des modules DeepFaceLive.'
    }
    $content = [regex]::Replace($content, $finalizePattern, [System.Text.RegularExpressions.MatchEvaluator]{ param($match) $finalizeReplacement }, 1)
}

if ($patched) {
    $content = [regex]::Replace(
        $content,
        'self\.face_swapper\.get_control_sheet\(\)\.model\)',
        "self.face_swapper.get_control_sheet().model,`r`n                userdata_path=userdata_path,`r`n                start_relay=True)",
        1
    )
    $content = [regex]::Replace($content, 'except OSError as error:', 'except (OSError, ValueError) as error:', 1)
}

if (-not (Test-Path -LiteralPath $bridgeTarget -PathType Leaf) -or
    (Get-FileHash -LiteralPath $bridgeSource).Hash -ne (Get-FileHash -LiteralPath $bridgeTarget).Hash) {
    Copy-Item -LiteralPath $bridgeSource -Destination $bridgeTarget -Force
}
if (-not (Test-Path -LiteralPath $relayTarget -PathType Leaf) -or
    (Get-FileHash -LiteralPath $relaySource).Hash -ne (Get-FileHash -LiteralPath $relayTarget).Hash) {
    Copy-Item -LiteralPath $relaySource -Destination $relayTarget -Force
}

if ($content -ne $originalContent) {
    $backupFile = "$appFile.griffon-backup-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
    Copy-Item -LiteralPath $appFile -Destination $backupFile
    $encoding = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($appFile, $content, $encoding)
    Write-Output "Sauvegarde créée : $backupFile"
}

Write-Output 'Connecteur Griffon installé. Redémarrez DeepFaceLive pour l’activer.'
