param(
  [string]$Dir = (Join-Path $PSScriptRoot '..\packages\app\src\i18n')
)

$files = Get-ChildItem -Path $Dir -Filter '*.ts' -File
$pattern = '(?m)^\s*"(?:command\.session\.(?:un)?share|toast\.session\.(?:un)?share|session\.share)[^"]*":\s*(?:\r?\n\s*)?"[^"]*"\s*,\s*\r?\n'

foreach ($f in $files) {
  $text = [IO.File]::ReadAllText($f.FullName)
  $renamed = $text -replace '"session\.share\.copy\.copied"', '"common.copied"'
  $stripped = [regex]::Replace($renamed, $pattern, '')
  if ($stripped -ne $text) {
    [IO.File]::WriteAllText($f.FullName, $stripped)
    Write-Host "Updated $($f.Name)"
  }
}
