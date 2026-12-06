# Installs the Backseat Browser helper from the test build published as a GitHub prerelease. It stands in for
# `npx backseat-browser@latest setup` until the package is on npm: it downloads the packed helper (the same file
# `npm pack` makes) and runs its `setup`, which copies the helper into your own folder. Works from any folder.
#
#   irm https://raw.githubusercontent.com/stdotwork/backseat-browser/main/scripts/install-test-build.ps1 | iex
#
# BACKSEAT_BROWSER_HELPER_URL replaces the download address (any URL Invoke-WebRequest accepts, or a local file path).
$__backseatExit = 0
& {
  param([object[]]$SetupArgs, [ref]$ExitCode)
  $ErrorActionPreference = 'Stop'

  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  } catch {
    # PowerShell 7+ negotiates TLS automatically.
  }

  $Url = if ($env:BACKSEAT_BROWSER_HELPER_URL) {
    $env:BACKSEAT_BROWSER_HELPER_URL
  } else {
    'https://github.com/stdotwork/backseat-browser/releases/download/helper-test-build/backseat-browser-helper.tgz'
  }

  $Node = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $Node) { $Node = Get-Command node -ErrorAction SilentlyContinue }
  if (-not $Node) {
    [Console]::Error.WriteLine('backseat-browser: Node.js 20 or newer is needed to install the helper (https://nodejs.org).')
    $ExitCode.Value = 1
    return
  }

  $Ver = (& $Node.Source -v).Trim()
  if ($LASTEXITCODE -ne 0 -or -not ($Ver -match '^v(\d+)\.')) {
    [Console]::Error.WriteLine('backseat-browser: Could not read the Node.js version.')
    $ExitCode.Value = 1
    return
  }
  if ([int]$Matches[1] -lt 20) {
    [Console]::Error.WriteLine("backseat-browser: Node.js 20 or newer is needed; this is $Ver.")
    $ExitCode.Value = 1
    return
  }

  $Tar = Get-Command tar.exe -ErrorAction SilentlyContinue
  if (-not $Tar) { $Tar = Get-Command tar -ErrorAction SilentlyContinue }
  if (-not $Tar) {
    [Console]::Error.WriteLine('backseat-browser: tar.exe is needed to unpack the helper.')
    $ExitCode.Value = 1
    return
  }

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
        [Console]::Error.WriteLine("backseat-browser: could not download $Url ($($_.Exception.Message))")
        $ExitCode.Value = 1
        return
      }
    }

    & $Tar.Source -xzf $Archive -C $Folder
    if ($LASTEXITCODE -ne 0) {
      [Console]::Error.WriteLine('backseat-browser: could not unpack the downloaded helper archive.')
      $ExitCode.Value = 1
      return
    }

    $Cli = Join-Path $Folder 'package\dist\cli.js'
    if (-not (Test-Path -LiteralPath $Cli)) {
      [Console]::Error.WriteLine('backseat-browser: the downloaded archive did not contain package\dist\cli.js.')
      $ExitCode.Value = 1
      return
    }

    if ($SetupArgs.Count -gt 0) {
      & $Node.Source $Cli setup @SetupArgs
    } else {
      & $Node.Source $Cli setup
    }
    $ExitCode.Value = $LASTEXITCODE
  } finally {
    Remove-Item -LiteralPath $Folder -Recurse -Force -ErrorAction SilentlyContinue
  }
} -SetupArgs $args -ExitCode ([ref]$__backseatExit)

if ($PSCommandPath) {
  exit $__backseatExit
}
$global:LASTEXITCODE = $__backseatExit
Remove-Variable -Name __backseatExit -ErrorAction SilentlyContinue
