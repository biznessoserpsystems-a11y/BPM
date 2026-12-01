# Makes a "Bizness-Ph-OS Server" shortcut (with the app icon) on the Desktop
# that starts the server, and optionally one in the Windows Startup folder so
# the server starts by itself when the computer turns on.
# Run through create-shortcuts.bat — a shortcut file stores the folder it
# points to, so it must be made HERE, after the bundle has been extracted to
# its permanent place, not inside the zip.
param([switch]$Startup)

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$target = Join-Path $here 'start-server.bat'
$icon = Join-Path $here 'bizness-ph-os.ico'
if (-not (Test-Path $target)) { Write-Host 'start-server.bat was not found next to this script.'; exit 1 }
if ($here -like '*\Temp\*' -or $here -like '*.zip*') {
  Write-Host 'This folder looks temporary (a zip or Temp folder). Extract the whole bundle to a permanent place first, e.g. C:\BiznessPhOS-Server, then run this again.'
  exit 1
}

function New-Shortcut($folder) {
  $path = Join-Path $folder 'Bizness-Ph-OS Server.lnk'
  $shell = New-Object -ComObject WScript.Shell
  $lnk = $shell.CreateShortcut($path)
  $lnk.TargetPath = $target
  $lnk.WorkingDirectory = $here
  $lnk.Description = 'Start the Bizness-Ph-OS server'
  if (Test-Path $icon) { $lnk.IconLocation = $icon }
  $lnk.Save()
  Write-Host ('Created: ' + $path)
}

# GetFolderPath follows OneDrive-redirected Desktops, unlike a hard-coded path
New-Shortcut ([Environment]::GetFolderPath('Desktop'))
if ($Startup) { New-Shortcut ([Environment]::GetFolderPath('Startup')) }
