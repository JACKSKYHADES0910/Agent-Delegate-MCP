[CmdletBinding()]
param(
  [string]$Version = '',
  [string]$Mode = '',
  [string]$Project = '',
  [string]$Archive = '',
  [string]$ChecksumFile = '',
  [switch]$AutoDelegate
)

if ($PSVersionTable.PSVersion.Major -lt 6) {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
}
$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($Version)) {
  if (-not [string]::IsNullOrWhiteSpace($env:AGENT_DELEGATE_VERSION)) { $Version = $env:AGENT_DELEGATE_VERSION }
  else { $Version = 'v2.1.1' }
}
if ($Version -notmatch '^[vV]?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)$') {
  throw "Invalid release version: $Version"
}
$versionNumber = $Matches[1]
$Version = 'v' + $versionNumber

if ([string]::IsNullOrWhiteSpace($Mode)) {
  if (-not [string]::IsNullOrWhiteSpace($env:AGENT_DELEGATE_MODE)) { $Mode = $env:AGENT_DELEGATE_MODE }
  else { $Mode = 'auto' }
}
if ($Mode -notin @('auto', 'api', 'desktop', 'multi')) { throw "Invalid AGENT_DELEGATE_MODE: $Mode" }
if ([string]::IsNullOrWhiteSpace($Archive) -and -not [string]::IsNullOrWhiteSpace($env:AGENT_DELEGATE_ARCHIVE)) {
  $Archive = $env:AGENT_DELEGATE_ARCHIVE
}
if ([string]::IsNullOrWhiteSpace($ChecksumFile) -and -not [string]::IsNullOrWhiteSpace($env:AGENT_DELEGATE_CHECKSUM_FILE)) {
  $ChecksumFile = $env:AGENT_DELEGATE_CHECKSUM_FILE
}
if ([string]::IsNullOrWhiteSpace($Project) -and -not [string]::IsNullOrWhiteSpace($env:AGENT_DELEGATE_PROJECT)) {
  $Project = $env:AGENT_DELEGATE_PROJECT
}
if (-not $AutoDelegate -and $env:AGENT_DELEGATE_AUTO_RULES -in @('1', 'true', 'TRUE', 'yes', 'YES')) {
  $AutoDelegate = $true
}

$zipName = "Agent-Delegate-MCP-$versionNumber.zip"
$releaseBase = "https://github.com/JACKSKYHADES0910/Agent-Delegate-MCP/releases/download/$Version"
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$tempDir = Join-Path $tempRoot ("agent-delegate-install-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tempDir -Force | Out-Null

try {
  $nodeCommand = Get-Command node -ErrorAction Stop
  $nodePath = $nodeCommand.Source
  if ([string]::IsNullOrWhiteSpace($nodePath)) { $nodePath = $nodeCommand.Path }
  $nodeVersion = (& $nodePath -p "process.versions.node").Trim()
  if ([int]($nodeVersion.Split('.')[0]) -lt 22) {
    throw "Node.js 22 or newer is required. Found $nodeVersion."
  }

  $downloadDir = Join-Path $tempDir 'download'
  New-Item -ItemType Directory -Path $downloadDir -Force | Out-Null
  if ([string]::IsNullOrWhiteSpace($Archive)) {
    $zipPath = Join-Path $downloadDir $zipName
    $sumPath = Join-Path $downloadDir 'SHA256SUMS.txt'
    Write-Host "Downloading Agent Delegate MCP $Version..."
    Invoke-WebRequest -UseBasicParsing -Uri "$releaseBase/$zipName" -OutFile $zipPath
    Invoke-WebRequest -UseBasicParsing -Uri "$releaseBase/SHA256SUMS.txt" -OutFile $sumPath
  } else {
    $zipPath = (Resolve-Path -LiteralPath $Archive).Path
    if ([string]::IsNullOrWhiteSpace($ChecksumFile)) {
      $candidate = Join-Path (Split-Path -Parent $zipPath) 'SHA256SUMS.txt'
      if (Test-Path -LiteralPath $candidate) { $ChecksumFile = $candidate }
    }
    if ([string]::IsNullOrWhiteSpace($ChecksumFile) -or -not (Test-Path -LiteralPath $ChecksumFile)) {
      throw 'Local Archive requires SHA256SUMS.txt or -ChecksumFile.'
    }
    $sumPath = (Resolve-Path -LiteralPath $ChecksumFile).Path
  }

  $sumLine = Get-Content -LiteralPath $sumPath |
    Where-Object { $_.TrimEnd().EndsWith("  $zipName", [StringComparison]::OrdinalIgnoreCase) } |
    Select-Object -First 1
  if ([string]::IsNullOrWhiteSpace($sumLine)) { throw "No checksum entry for $zipName." }
  $expected = ($sumLine.Trim() -split '\s+')[0].ToLowerInvariant()
  $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $zipPath).Hash.ToLowerInvariant()
  if ($actual -ne $expected) { throw "SHA-256 mismatch for $zipName." }

  $extractDir = Join-Path $tempDir 'extract'
  Expand-Archive -LiteralPath $zipPath -DestinationPath $extractDir -Force
  $packageDir = Join-Path $extractDir "Agent-Delegate-MCP-$versionNumber"
  $setup = Join-Path $packageDir 'setup.mjs'
  if (-not (Test-Path -LiteralPath $setup)) { throw 'The release archive does not contain setup.mjs.' }

  if ([string]::IsNullOrWhiteSpace($Project)) {
    $candidate = (Get-Location).Path
    $candidateTrim = $candidate.TrimEnd('\', '/')
    $homeTrim = (Resolve-Path -LiteralPath $HOME).Path.TrimEnd('\', '/')
    $rootTrim = [IO.Path]::GetPathRoot($candidate).TrimEnd('\', '/')
    $looksLikePackage = Test-Path -LiteralPath (Join-Path $candidate 'setup.mjs') -PathType Leaf
    if ($candidateTrim -ne $homeTrim -and $candidateTrim -ne $rootTrim -and -not $looksLikePackage) {
      $Project = $candidate
    }
  }

  $setupArgs = @($setup, 'install', '--mode', $Mode)
  if (-not [string]::IsNullOrWhiteSpace($Project)) {
    if (-not (Test-Path -LiteralPath $Project -PathType Container)) {
      throw "Project directory does not exist: $Project"
    }
    $setupArgs += @('--project', (Resolve-Path -LiteralPath $Project).Path)
  }
  if ($AutoDelegate) { $setupArgs += '--auto-delegate' }

  & $nodePath @setupArgs
  if ($LASTEXITCODE -ne 0) { throw "Installation failed with exit code $LASTEXITCODE." }
} finally {
  $resolvedTemp = [IO.Path]::GetFullPath($tempDir)
  if ($resolvedTemp.StartsWith($tempRoot, [StringComparison]::OrdinalIgnoreCase) -and
      (Split-Path -Leaf $resolvedTemp).StartsWith('agent-delegate-install-', [StringComparison]::OrdinalIgnoreCase)) {
    Remove-Item -LiteralPath $resolvedTemp -Recurse -Force -ErrorAction SilentlyContinue
  }
}
