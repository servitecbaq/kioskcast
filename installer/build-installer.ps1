# Empaqueta el hub de KioskCast en un instalador de Windows (KioskCast-Setup.exe).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File installer\build-installer.ps1
#
#   Pruebas sin tocar una instalación de verdad (otro servicio y otros puertos):
#   ... -File installer\build-installer.ps1 -ServiceName KioskCastHubTest -HttpPort 8441 -UdpPort 8442 `
#       -DefaultRoot "{sd}\KioskCastTest\hub"
#
# Qué hace, en orden:
#   1. Baja el zip oficial de un Node LTS portable y se queda con su node.exe Y su npm.
#      Con ESA npm —y con ESE node en el PATH, que es lo que de verdad manda— instala las
#      dependencias: better-sqlite3 trae un binario por cada ABI de Node y, si lo descarga
#      el Node de este PC, el node.exe del instalador no podría cargarlo.
#   2. Baja nssm.exe (o reutiliza el que haya en la caché del stage).
#   3. Llama a ISCC.exe (Inno Setup 6) sobre installer.iss.
#
# Nada de esto toca hub\data: el stage se construye desde cero y data\ no se copia.
# El stage se monta fuera de Drive (por defecto %LOCALAPPDATA%\kioskcast-build\dist-installer);
# el .exe final sale en su carpeta output\.
# Requiere conexión a Internet la primera vez.

param(
    [string]$OutDir = '',
    [string]$IsccPath = '',
    [string]$NodeVersion = '',
    # Los tres siguientes son para PROBAR el instalador en un PC que ya tiene el hub arriba:
    # otro nombre de servicio y otros puertos no chocan con la instalación de verdad.
    [string]$ServiceName = 'KioskCastHub',
    [int]$HttpPort = 8421,
    [int]$UdpPort = 8422,
    [string]$DefaultRoot = ''
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # sin esto, Invoke-WebRequest con 30 MB tarda una eternidad
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$InstallerDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoDir = Split-Path -Parent $InstallerDir
$HubDir = Join-Path $RepoDir 'hub'
# El stage NO se monta dentro de Drive: Google Drive sincroniza D:\02-Clouds y se lleva por
# delante los .node y los .exe que npm y ISCC están escribiendo (bloqueos, archivos a medias).
# Fuera del disco sincronizado la compilación acaba siempre; -OutDir sigue permitiendo otra ruta.
if (-not $OutDir) { $OutDir = Join-Path $env:LOCALAPPDATA 'kioskcast-build\dist-installer' }
if (-not (Split-Path -IsAbsolute $OutDir)) { $OutDir = Join-Path $RepoDir $OutDir }
$CacheDir = Join-Path $OutDir 'cache'
$StageDir = Join-Path $OutDir 'app'
$BinDir = Join-Path $OutDir 'bin'
$OutPut = Join-Path $OutDir 'output'

function Write-Step($mensaje) { Write-Host "`n== $mensaje" -ForegroundColor Cyan }

function Save-Url($Url, $Dest, $UserAgent = '') {
    try {
        if ($UserAgent) { Invoke-WebRequest -Uri $Url -OutFile $Dest -UserAgent $UserAgent }
        else { Invoke-WebRequest -Uri $Url -OutFile $Dest }
    } catch {
        # Un zip a medias en el caché reaparecería en el siguiente intento como error imposible de entender.
        Remove-Item -LiteralPath $Dest -Force -ErrorAction SilentlyContinue
        throw
    }
}

# ------------------------------------------------------------------ stage limpio
Write-Step 'Preparando dist-installer'
foreach ($d in @($OutDir, $CacheDir, $BinDir, $OutPut)) {
    if (-not (Test-Path $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }
}
if (Test-Path $StageDir) { Remove-Item -LiteralPath $StageDir -Recurse -Force }
New-Item -ItemType Directory -Path $StageDir | Out-Null

# Los .js van juntos: server.js importa analizar-medio.js, recodificar.js y adb.js, así que un
# stage sin ellos arranca y muere en el import (ERR_MODULE_NOT_FOUND) con el servicio en restart.
foreach ($f in @('server.js', 'analizar-medio.js', 'recodificar.js', 'adb.js', 'package.json', 'package-lock.json')) {
    $origen = Join-Path $HubDir $f
    if (-not (Test-Path $origen)) { throw "Falta $origen. Ejecuta este script desde la copia del repo." }
    Copy-Item $origen $StageDir
}
# La GPL-3.0 exige que quien reciba el programa reciba también la licencia: sin estos dos
# archivos en {app}, el instalador repartiría binarios sin el texto que ampara ese reparto.
foreach ($f in @('LICENSE', 'NOTICE')) {
    $origen = Join-Path $RepoDir $f
    if (-not (Test-Path $origen)) { throw "Falta $origen (licencia GPL-3.0). Ejecuta desde la copia del repo." }
    Copy-Item $origen $StageDir
}
# public\ viaja entero menos el contenido de media (allí están los vídeos subidos por el panel)
$src = Join-Path $HubDir 'public'
$dst = Join-Path $StageDir 'public'
Copy-Item $src $dst -Recurse -Force
Get-ChildItem -LiteralPath (Join-Path $dst 'media') -Recurse -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force
New-Item -ItemType Directory -Path (Join-Path $dst 'media') -Force | Out-Null
Remove-Item -LiteralPath (Join-Path $StageDir 'data') -Recurse -Force -ErrorAction SilentlyContinue
Write-Host "  Stage: $StageDir (sin data, media vacío)"

# ------------------------------------------------------------------ Node LTS portable
Write-Step 'Consiguiendo Node LTS portable'
$NodeHome = Join-Path $CacheDir 'node'
# 22 por defecto: es la LTS que tiene prebuild de better-sqlite3 para win32-x64 (ABI 127).
# Con Node 20 (ABI 115) better-sqlite3 12.x no publica binario y node-gyp exigiría
# Visual Studio, así que el instalador saldría mal en cualquier PC sin compilador.
if ($NodeVersion -match '\.') {
    $elegida = 'v' + ($NodeVersion -replace '^[vV]', '')          # versión exacta pedida a mano
} else {
    $linea = if ($NodeVersion) { $NodeVersion -replace '^[vV]', '' } else { '22' }
    $fijas = @{ '20' = 'v20.20.2'; '22' = 'v22.23.4'; '24' = 'v24.22.2' }
    try {
        $dist = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json'
        $elegida = ($dist | Where-Object { $_.version -like "v$linea.*" -and $_.lts } | Select-Object -First 1).version
        if (-not $elegida) { throw "no hay LTS v$linea.x en el índice" }
    } catch {
        if (-not $fijas.ContainsKey($linea)) { throw "v$linea sin versión fija conocida: pásala exacta con -NodeVersion" }
        $elegida = $fijas[$linea]   # red caída o índice raro: versión probada y descargable
        Write-Host "  No se pudo consultar el índice, uso $elegida" -ForegroundColor Yellow
    }
}
$zip = Join-Path $CacheDir "node-$elegida-win-x64.zip"
$carpeta = Join-Path $NodeHome "node-$elegida-win-x64"
if (-not (Test-Path (Join-Path $carpeta 'node.exe'))) {
    if (-not (Test-Path $zip)) {
        $url = "https://nodejs.org/dist/$elegida/node-$elegida-win-x64.zip"
        Write-Host "  Descargando $url"
        Save-Url $url $zip
    }
    if (Test-Path $NodeHome) { Remove-Item -LiteralPath $NodeHome -Recurse -Force }
    New-Item -ItemType Directory -Path $NodeHome -Force | Out-Null
    Write-Host '  Descomprimiendo…'
    Expand-Archive -LiteralPath $zip -DestinationPath $NodeHome -Force
}
$NodeExe = Join-Path $carpeta 'node.exe'
$NpmCli = Join-Path $carpeta 'node_modules\npm\bin\npm-cli.js'
if (-not (Test-Path $NodeExe)) { throw "node.exe no apareció en $carpeta" }
if (-not (Test-Path $NpmCli)) { throw "el npm del zip no está en $NpmCli" }
Copy-Item $NodeExe $BinDir -Force
Write-Host "  $elegida  ->  $BinDir\node.exe"

# ------------------------------------------------------------------ dependencias
Write-Step 'Instalando dependencias con el Node del instalador'
$env:npm_config_cache = Join-Path $CacheDir 'npm'
$env:npm_config_loglevel = 'warn'
# El PATH manda: los scripts postinstall (prebuild-install) se lanzan con un .cmd que
# llama a «node» del PATH, no al node.exe que estemos invocando aquí. Sin esta línea,
# better-sqlite3 descarga su binario para el Node de este PC y el node.exe del
# instalador lo rechaza con ERR_DLOPEN_FAILED (NODE_MODULE_VERSION 137 vs 115).
$env:Path = "$carpeta;$env:Path"
Push-Location $StageDir
try {
    & $NodeExe $NpmCli ci --omit=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm ci salió con $LASTEXITCODE" }
    # No basta con que exista el .node: hay que cargarlo con el node que se empaqueta.
    & $NodeExe -e "const D=require('better-sqlite3'); const d=new D(':memory:'); d.exec('create table t(x)');"
    if ($LASTEXITCODE -ne 0) {
        throw @"
better-sqlite3 no carga bajo el node empaquetado (sale con $LASTEXITCODE).
Suele ser el binario de otro ABI: borra $StageDir\node_modules y vuelve a intentarlo.
"@
    }
} finally { Pop-Location }
$abi = & $NodeExe -p 'process.versions.modules'
Write-Host "  node_modules listo y verificado (ABI $abi)"

# ------------------------------------------------------------------ NSSM
Write-Step 'Consiguiendo nssm.exe'
$Nssm = Join-Path $BinDir 'nssm.exe'
if (-not (Test-Path $Nssm)) {
    $previo = Join-Path $CacheDir 'nssm.exe'
    if (Test-Path $previo) {
        Copy-Item $previo $Nssm
        Write-Host '  reutilizando dist-installer\cache\nssm.exe'
    } else {
        $nzip = Join-Path $CacheDir 'nssm-2.24.zip'
        try {
            if (-not (Test-Path $nzip)) {
                # nssm.cc responde 503 al User-Agent por defecto de PowerShell; con uno de navegador deja pasar el zip.
                $ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
                Invoke-WebRequest -Uri 'https://nssm.cc/release/nssm-2.24.zip' -OutFile $nzip -UserAgent $ua
            }
            $ndst = Join-Path $CacheDir 'nssm'
            if (Test-Path $ndst) { Remove-Item -LiteralPath $ndst -Recurse -Force }
            Expand-Archive -LiteralPath $nzip -DestinationPath $ndst -Force
            $encontrado = Get-ChildItem -LiteralPath $ndst -Recurse -Filter nssm.exe |
                Where-Object { $_.FullName -match 'win64' } | Select-Object -First 1
            if (-not $encontrado) { throw 'el zip no trae nssm de 64 bits' }
            Copy-Item $encontrado.FullName $Nssm
            Copy-Item $encontrado.FullName $previo -Force
        } catch {
            Write-Host @"
  No se pudo bajar nssm ($($_.Exception.Message)).
  Descarga nssm.exe de 64 bits a mano desde https://nssm.cc/download y cópialo a:
      $previo
  Vuelve a lanzar este script y lo usará.
"@ -ForegroundColor Yellow
            throw 'falta nssm.exe'
        }
    }
}
Write-Host "  $Nssm"

# ------------------------------------------------------------------ ISCC
Write-Step 'Compilando el instalador con Inno Setup'
if (-not $IsccPath) {
    $candidatos = @(
        "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
        "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
        # winget install JRSoftware.InnoSetup sin elevación la deja aquí, en el perfil del usuario.
        "$env:LocalAppData\Programs\Inno Setup 6\ISCC.exe"
    )
    $IsccPath = $candidatos | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $IsccPath) {
        $cmd = Get-Command iscc -ErrorAction SilentlyContinue
        if ($cmd) { $IsccPath = $cmd.Source }
    }
}
if (-not $IsccPath -or -not (Test-Path $IsccPath)) {
    Write-Host @"
  ISCC.exe no aparece por ningún lado. Instala Inno Setup 6 (gratis):
      winget install --id JRSoftware.InnoSetup
  o bájalo de https://jrsoftware.org/isdl.php  y vuelve a lanzar este script.
  (Si está en otro sitio, pásalo: -IsccPath 'C:\ruta\ISCC.exe')
"@ -ForegroundColor Yellow
    throw 'falta Inno Setup 6'
}
$iss = Join-Path $InstallerDir 'installer.iss'
$hubJson = Get-Content -LiteralPath (Join-Path $HubDir 'package.json') -Raw | ConvertFrom-Json
$defines = @(
    # /D, no /S: el /S del ISCC no pisa un #define ya escrito en el script y el stage se quedaría
    # en la ruta de ejemplo del .iss (error «No files found matching ..\dist-installer\app\*»).
    "/DStageDir=$OutDir",
    "/DMyAppVersion=$($hubJson.version)",
    "/DServiceName=$ServiceName",
    "/DHttpPort=$HttpPort",
    "/DUdpPort=$UdpPort"
)
if ($DefaultRoot) { $defines += "/DDefaultRoot=$DefaultRoot" }
# Un build de pruebas no debe pisar el instalador bueno que vive en la misma carpeta, ni —sobre
# todo— registrarse como la misma aplicación: con el mismo AppId Inno instalaria encima de
# C:\KioskCast\hub. Otro AppId y otro nombre lo dejan como una aplicación aparte.
if ($ServiceName -ne 'KioskCastHub') {
    $defines += '/DOutputBaseFilename=KioskCast-Setup-pruebas'
    $defines += '/DMyAppName=KioskCast Hub PRUEBAS'
    $defines += '/DAppId={{7B62A5C4-9E1F-4D2A-8C3B-1F0E5D6A7B21}'
}
& $IsccPath @("/O$OutPut") $defines $iss
if ($LASTEXITCODE -ne 0) { throw "ISCC salió con $LASTEXITCODE" }

$nombreExe = if ($ServiceName -ne 'KioskCastHub') { 'KioskCast-Setup-pruebas.exe' } else { 'KioskCast-Setup.exe' }
$exe = Join-Path $OutPut $nombreExe
if (-not (Test-Path $exe)) { throw "ISCC terminó pero no dejó $exe" }
$hash = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash
Write-Host "`nInstalador listo:" -ForegroundColor Green
Write-Host ("  {0}  ({1:N1} MB, sha256 {2}…)" -f $exe, ((Get-Item $exe).Length / 1MB), $hash.Substring(0, 16))

# ------------------------------------------------------------------ manifiesto del build
# Sin esto, dos .exe con el mismo nombre en la misma carpeta son indiferenciables y no hay forma
# de saber cuál lleva el hub de qué commit. Se escribe al lado del ejecutable, no dentro: así lo
# lee el que instala sin desempaquetar nada.
# (Get-Content -Raw).Contains y no Select-String: con -SimpleMatch el patrón es literal y un
#  «m\.type» escapado no casa nunca — daría «SIN playback» sobre un server.js perfecto.)
function Test-StageModern($ruta) {
    (Test-Path -LiteralPath $ruta) -and
        ((Get-Content -LiteralPath $ruta -Raw).Contains("m.type === 'playback'"))
}
$commit = ''
try { $commit = (& git -C $RepoDir rev-parse --short HEAD 2>$null) } catch { }
$manifesto = @(
    "KioskCast — instalador del hub",
    "  generado  : $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')",
    "  archivo    : $nombreExe",
    "  sha256     : $hash",
    "  tamaño     : $((Get-Item $exe).Length) bytes",
    "  versión    : $($hubJson.version)   (la que declara installer.iss; viene de hub\package.json)",
    "  commit     : $(if ($commit) { $commit } else { 'desconocido (esto no es un working copy de git)' })",
    "  servicio   : $ServiceName  http $HttpPort / udp $UdpPort",
    "  hub\server.js del stage: $(if (Test-StageModern (Join-Path $StageDir 'server.js')) { 'con el aviso de playback (build unificado, 2026-11-02 en adelante)' } else { 'SIN el aviso de playback: stage anterior a la unificación, no lo instales' })",
    "  node       : $elegida (ABI $abi)"
) -join "`r`n"
$rutaManifesto = [IO.Path]::ChangeExtension($exe, '.txt')
Set-Content -LiteralPath $rutaManifesto -Value $manifesto -Encoding UTF8
Write-Host "  manifiesto: $rutaManifesto"
