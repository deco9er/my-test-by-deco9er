param([string]$Jdk, [string]$BuildTools, [string]$PlatformJar, [string]$Output)
$ErrorActionPreference = 'Stop'
function Invoke-Checked {
    param([string]$Executable, [string[]]$Arguments)
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Executable exited with code $LASTEXITCODE" }
}
$env:JAVA_HOME = (Resolve-Path -LiteralPath $Jdk).Path
$sdk = (Resolve-Path -LiteralPath $BuildTools).Path
$android = (Resolve-Path -LiteralPath $PlatformJar).Path
$out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output)
Push-Location $PSScriptRoot
try {
    New-Item -ItemType Directory -Force obj/classes,obj/dex,obj/staging | Out-Null
    Copy-Item assets/index.html,assets/design.css,assets/progress.js,assets/quiz.js,assets/mtf.js,assets/ocr.js,assets/ocr-data.js,assets/ocr-simd.js,assets/ocr-legacy.js,assets/mytest.png obj/staging
    Invoke-Checked "$sdk/aapt.exe" @('package','-f','-M','AndroidManifest.xml','-S','res','-A','obj/staging','-I',$android,'-F','obj/base.apk')
    Invoke-Checked "$env:JAVA_HOME/bin/javac.exe" @('--release','8','-encoding','UTF-8','-classpath',$android,'-d','obj/classes','src/MainActivity.java','src/UpdateApkProvider.java')
    $classes = @(Get-ChildItem obj/classes -Recurse -Filter *.class | ForEach-Object FullName)
    Invoke-Checked "$sdk/d8.bat" (@('--min-api','26','--lib',$android,'--output','obj/dex')+$classes)
    Push-Location obj/dex
    try { Invoke-Checked "$sdk/aapt.exe" @('add','../base.apk','classes.dex') }
    finally { Pop-Location }
    Invoke-Checked "$sdk/zipalign.exe" @('-f','-p','4','obj/base.apk','obj/aligned.apk')
    if (!(Test-Path obj/debug.p12)) {
        Invoke-Checked "$env:JAVA_HOME/bin/keytool.exe" @('-genkeypair','-keystore','obj/debug.p12','-storepass','android','-keypass','android','-alias','androiddebugkey','-dname','CN=Android Debug,O=Local,C=US','-keyalg','RSA','-keysize','2048','-validity','10000')
    }
    Invoke-Checked "$sdk/apksigner.bat" @('sign','--ks','obj/debug.p12','--ks-pass','pass:android','--out',$out,'obj/aligned.apk')
    Invoke-Checked "$sdk/apksigner.bat" @('verify','--verbose',$out)
    Invoke-Checked "$sdk/aapt.exe" @('dump','badging',$out)
} finally { Pop-Location }
