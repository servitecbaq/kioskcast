# Regenera installer\kioskcast.ico a partir del favicon de marca del panel.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File installer\make-icon.ps1
#
# El .ico va con entradas BMP de 32 bits, no con PNG incrustadas: ISCC rechaza estas últimas en
# SetupIconFile, y las entradas BMP son las que dibujan igual Explorer, "Aplicaciones" y el propio
# instalador. Se declaran 7 tamaños porque el 16x16 del árbol de "Aplicaciones" no se puede
# obtener reescalando el de 256 sin perder la marca.
#
# Sólo hace falta cuando cambia el logo. El resultado se versiona junto al instalador.

param(
    [string]$Origen = '',
    [string]$Destino = '',
    [int[]]$Tamanos = @(16, 24, 32, 48, 64, 128, 256)
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$raiz = Split-Path -Parent $PSScriptRoot
if (-not $Origen) { $Origen = Join-Path $raiz 'hub\public\img\brand\favicon-180.png' }
if (-not $Destino) { $Destino = Join-Path $PSScriptRoot 'kioskcast.ico' }
if (-not (Test-Path $Origen)) { throw "Falta el logo de origen: $Origen" }

$fuente = New-Object System.Drawing.Bitmap $Origen
$entradas = @()

foreach ($t in $Tamanos) {
    $bmp = New-Object System.Drawing.Bitmap $t, $t
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    # El bicúbico muestrea medio píxel fuera del borde; sin este margen de 1 px quedaba un halo
    # transparente rodeando la marca.
    $g.DrawImage($fuente, (New-Object System.Drawing.Rectangle -ArgumentList @(-1, -1, ($t + 2), ($t + 2))))
    $g.Dispose()

    $datos = $bmp.LockBits((New-Object System.Drawing.Rectangle 0, 0, $t, $t),
        [System.Drawing.Imaging.ImageLockMode]::ReadOnly,
        [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $bytes = $t * $t * 4
    $argb = New-Object byte[] $bytes
    [System.Runtime.InteropServices.Marshal]::Copy($datos.Scan0, $argb, 0, $bytes)
    $bmp.UnlockBits($datos)

    # El ICO guarda las filas de abajo hacia arriba.
    $pixeles = New-Object byte[] $bytes
    for ($fila = 0; $fila -lt $t; $fila++) {
        [Array]::Copy($argb, ($fila * $t * 4), $pixeles, (($t - 1 - $fila) * $t * 4), ($t * 4))
    }
    $bmp.Dispose()

    # Máscara AND: 1 bit por píxel, filas alineadas a 4 bytes. Toda cero: el recorte real lo hace
    # el canal alfa del XOR, y una máscara con unos dejaría la marca con un borde negro.
    $filaMask = [int]([Math]::Ceiling([Math]::Ceiling($t / 8.0) / 4.0) * 4)
    $mask = New-Object byte[] ($filaMask * $t)

    $cab = New-Object byte[] 40
    $w = [System.IO.BinaryWriter]::new((New-Object System.IO.MemoryStream -ArgumentList @($cab, 40)))
    $w.BaseStream.Position = 0
    $w.Write([uint32]40); $w.Write([int32]$t); $w.Write([int32]($t * 2))
    $w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]0)
    $w.Write([uint32]($pixeles.Length + $mask.Length))
    $w.Write([int32]0); $w.Write([int32]0); $w.Write([uint32]0); $w.Write([uint32]0)
    $w.Flush()

    $imagen = New-Object byte[] ($cab.Length + $pixeles.Length + $mask.Length)
    [Array]::Copy($cab, 0, $imagen, 0, $cab.Length)
    [Array]::Copy($pixeles, 0, $imagen, $cab.Length, $pixeles.Length)
    [Array]::Copy($mask, 0, $imagen, ($cab.Length + $pixeles.Length), $mask.Length)
    $entradas += , $imagen
}
$fuente.Dispose()

$ms = New-Object System.IO.MemoryStream
$bw = New-Object System.IO.BinaryWriter $ms
$bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$entradas.Count)
$desplazamiento = 6 + (16 * $entradas.Count)
foreach ($img in $entradas) {
    $t = [BitConverter]::ToInt32($img, 4)
    # En el directorio, 0 significa 256; en el encabezado BMP va el tamaño real.
    $bw.Write([byte]($(if ($t -ge 256) { 0 } else { $t })))
    $bw.Write([byte]($(if ($t -ge 256) { 0 } else { $t })))
    $bw.Write([byte]0); $bw.Write([byte]0)
    $bw.Write([uint16]1); $bw.Write([uint16]32)
    $bw.Write([uint32]$img.Length); $bw.Write([uint32]$desplazamiento)
    $desplazamiento += $img.Length
}
foreach ($img in $entradas) { $bw.Write($img) }
$bw.Flush()
[IO.File]::WriteAllBytes($Destino, $ms.ToArray())
$ms.Dispose()

# Comprobación de lo único que puede romper ISCC sin avisar: que el directorio y los desplazamientos
# cuadren y de que el último byte del archivo sea el último byte de la última entrada.
$b = [IO.File]::ReadAllBytes($Destino)
$n = [BitConverter]::ToUInt16($b, 4)
$ultimo = [BitConverter]::ToUInt32($b, 6 + 16 * ($n - 1) + 12) + [BitConverter]::ToUInt32($b, 6 + 16 * ($n - 1) + 8)
if ($ultimo -ne $b.Length) { throw "El .ico queda truncado: último byte esperado $ultimo, archivo $($b.Length)" }
try { $ic = New-Object System.Drawing.Icon $Destino; $ic.Dispose() } catch { throw "El .ico no es legible: $($_.Exception.Message)" }

Write-Host "  $Destino  ($($b.Length) bytes, $n tamaños: $($Tamanos -join ', '))"
