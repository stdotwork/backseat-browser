# Installs the Backseat Browser helper from the test build published as a GitHub prerelease. It stands in for
# `npx backseat-browser@latest setup` until the package is on npm: it downloads the packed helper (the same file
# `npm pack` makes) and runs its `setup`, which copies the helper into your own folder. Works from any folder.
#
#   irm https://raw.githubusercontent.com/stdotwork/backseat-browser/main/scripts/install-test-build.ps1 | iex
#
# BACKSEAT_BROWSER_HELPER_URL replaces the download address (any URL Invoke-WebRequest accepts, or a local file path).
$ErrorActionPreference = 'Stop'

function Fail([string]$Message) {
  [Console]::Error.WriteLine("backseat-browser: $Message")
  exit 1
}

$Url = if ($env:BACKSEAT_BROWSER_HELPER_URL) {
  $env:BACKSEAT_BROWSER_HELPER_URL
} else {
  'https://github.com/stdotwork/backseat-browser/releases/download/helper-test-build/backseat-browser-helper.tgz'
}

$Node = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $Node) { $Node = Get-Command node -ErrorAction SilentlyContinue }
if (-not $Node) {
  Fail 'Node.js 20 or newer is needed to install the helper (https://nodejs.org).'
}

$MajorText = & $Node.Source -p 'process.versions.node.split(".")[0]'
if ($LASTEXITCODE -ne 0) { Fail 'Could not read the Node.js version.' }
if ([int]$MajorText -lt 20) {
  $Ver = & $Node.Source -v
  Fail "Node.js 20 or newer is needed; this is $Ver."
}

$Tar = Get-Command tar.exe -ErrorAction SilentlyContinue
if (-not $Tar) { $Tar = Get-Command tar -ErrorAction SilentlyContinue }
if (-not $Tar) { Fail 'tar.exe is needed to unpack the helper.' }

$Folder = Join-Path ([System.IO.Path]::GetTempPath()) ("backseat-browser-" + [System.Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $Folder -Force | Out-Null

try {
  $Archive = Join-Path $Folder 'helper.tgz'
  if (Test-Path -LiteralPath $Url) {
    Copy-Item -LiteralPath $Url -Destination $Archive -Force
  } elseif ($Url -match '^file:///') {
    $LocalPath = [System.Uri]::new($Url).LocalPath
    Copy-Item -LiteralPath $LocalPath -Destination $Archive -Force
  } else {
    try {
      Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $Archive
    } catch {
      Fail "could not download $Url ($($_.Exception.Message))"
    }
  }

  & $Tar.Source -xzf $Archive -C $Folder
  if ($LASTEXITCODE -ne 0) { Fail 'could not unpack the downloaded helper archive.' }

  $Cli = Join-Path $Folder 'package\dist\cli.js'
  if (-not (Test-Path -LiteralPath $Cli)) { Fail 'the downloaded archive did not contain package\dist\cli.js.' }

  & $Node.Source $Cli setup @args
  exit $LASTEXITCODE
} finally {
  Remove-Item -LiteralPath $Folder -Recurse -Force -ErrorAction SilentlyContinue
}
