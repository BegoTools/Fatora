Add-Type -AssemblyName System.Drawing

$repoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$masterPath = Join-Path $repoRoot 'icon.png'
$iconDirectory = Join-Path $repoRoot 'src-tauri\icons'
$assetsDirectory = Join-Path $repoRoot 'src\assets'
$publicDirectory = Join-Path $repoRoot 'public'

if (-not (Test-Path $masterPath)) {
  throw "Master icon not found at $masterPath"
}

$sourceBytes = [System.IO.File]::ReadAllBytes($masterPath)
$sourceStream = New-Object System.IO.MemoryStream (,$sourceBytes)
$master = New-Object System.Drawing.Bitmap($sourceStream)

function Save-ResizedPng([System.Drawing.Bitmap]$src, [int]$size, [string]$targetPath) {
  $dir = Split-Path -Parent $targetPath
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  $canvas = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($canvas)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $g.DrawImage($src, 0, 0, $size, $size)
  $g.Dispose()
  $canvas.Save($targetPath, [System.Drawing.Imaging.ImageFormat]::Png)
  $canvas.Dispose()
}

function Save-MultiSizeIco([System.Drawing.Bitmap]$src, [string]$targetPath) {
  $dir = Split-Path -Parent $targetPath
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  $pngImages = @()
  foreach ($size in 16, 32, 48, 128, 256) {
    $canvas = New-Object System.Drawing.Bitmap $size, $size
    $g = [System.Drawing.Graphics]::FromImage($canvas)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $g.DrawImage($src, 0, 0, $size, $size)
    $g.Dispose()
    $memory = New-Object System.IO.MemoryStream
    $canvas.Save($memory, [System.Drawing.Imaging.ImageFormat]::Png)
    $pngImages += [PSCustomObject]@{ Size = $size; Bytes = $memory.ToArray() }
    $memory.Dispose()
    $canvas.Dispose()
  }

  $stream = [System.IO.File]::Open($targetPath, [System.IO.FileMode]::Create)
  $writer = New-Object System.IO.BinaryWriter $stream
  $writer.Write([UInt16]0)
  $writer.Write([UInt16]1)
  $writer.Write([UInt16]$pngImages.Count)
  $offset = 6 + (16 * $pngImages.Count)
  foreach ($entry in $pngImages) {
    $dimension = if ($entry.Size -eq 256) { 0 } else { $entry.Size }
    $writer.Write([Byte]$dimension)
    $writer.Write([Byte]$dimension)
    $writer.Write([Byte]0)
    $writer.Write([Byte]0)
    $writer.Write([UInt16]1)
    $writer.Write([UInt16]32)
    $writer.Write([UInt32]$entry.Bytes.Length)
    $writer.Write([UInt32]$offset)
    $offset += $entry.Bytes.Length
  }
  foreach ($entry in $pngImages) {
    $writer.Write($entry.Bytes)
  }
  $writer.Dispose()
}

# Web & React assets
Save-ResizedPng $master 512 (Join-Path $assetsDirectory 'logo.png')
Save-ResizedPng $master 128 (Join-Path $publicDirectory 'favicon.png')
Save-MultiSizeIco $master (Join-Path $publicDirectory 'favicon.ico')

# Tauri baseline icons
Save-ResizedPng $master 32 (Join-Path $iconDirectory '32x32.png')
Save-ResizedPng $master 64 (Join-Path $iconDirectory '64x64.png')
Save-ResizedPng $master 128 (Join-Path $iconDirectory '128x128.png')
Save-ResizedPng $master 256 (Join-Path $iconDirectory '128x128@2x.png')
Save-ResizedPng $master 512 (Join-Path $iconDirectory 'icon.png')
Save-MultiSizeIco $master (Join-Path $iconDirectory 'icon.ico')

$master.Dispose()
$sourceStream.Dispose()
Write-Output "Generated web and Tauri icons from $masterPath"
