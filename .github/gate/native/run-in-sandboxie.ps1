# Runs the native gate inside a disposable Sandboxie-Plus box and propagates
# its report and exit code back to the host repository.

[CmdletBinding()]
param(
    [string] $RootDir = '',
    [string] $Only = '',
    [string] $BoxName = 'CQBGate',
    [string] $SandboxieDirectory = "$env:ProgramFiles\Sandboxie-Plus"
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($RootDir)) {
    $RootDir = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
} else {
    $RootDir = (Resolve-Path $RootDir).Path
}

$startExe = Join-Path $SandboxieDirectory 'Start.exe'
$sbieIni = Join-Path $SandboxieDirectory 'SbieIni.exe'

function Write-GateMessage {
    param([string] $Message)
    Write-Host "[native-sandboxie] $Message"
}

function Invoke-External {
    param(
        [string] $FilePath,
        [string[]] $ArgumentList = @()
    )
    $output = & $FilePath @ArgumentList 2>&1
    $exitCode = $LASTEXITCODE
    if ($output) {
        $output | ForEach-Object { Write-Host $_ }
    }
    return $exitCode
}

function Get-SandboxReportCandidate {
    $sandboxRoot = 'C:\Sandbox'
    if (-not (Test-Path -LiteralPath $sandboxRoot -PathType Container)) {
        return $null
    }

    $drivePrefix = $RootDir.Substring(0, 3)
    if ($drivePrefix -notmatch '^[A-Za-z]:\\$') {
        return $null
    }
    $relativeDirectory = $RootDir.Substring(3)
    $userDirectories = Get-ChildItem -LiteralPath $sandboxRoot -Directory -ErrorAction SilentlyContinue
    foreach ($userDirectory in $userDirectories) {
        $boxDirectory = Join-Path $userDirectory.FullName $BoxName
        $candidate = Join-Path (Join-Path (Join-Path $boxDirectory 'drive') $relativeDirectory) '.gate\native-report.json'
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            return (Get-Item -LiteralPath $candidate).FullName
        }
    }
    return $null
}

function Clear-SandboxBox {
    $terminateExit = Invoke-External -FilePath $startExe -ArgumentList @("/box:$BoxName", '/terminate')
    if ($terminateExit -ne 0) {
        Write-GateMessage "No running processes to terminate in $BoxName (exit $terminateExit)."
    }
    $deleteExit = Invoke-External -FilePath $startExe -ArgumentList @("/box:$BoxName", 'delete_contents')
    if ($deleteExit -ne 0) {
        throw "Could not clear Sandboxie box $BoxName (exit $deleteExit)."
    }
}

if (-not (Test-Path -LiteralPath $startExe -PathType Leaf)) {
    Write-Error "Sandboxie-Plus launcher not found: $startExe"
    exit 1
}
if (-not (Test-Path -LiteralPath $sbieIni -PathType Leaf)) {
    Write-Error "Sandboxie-Plus configuration utility not found: $sbieIni"
    exit 1
}

$npmCommand = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npmCommand) {
    Write-Error 'npm.cmd was not found on PATH.'
    exit 1
}

$gateDirectory = Join-Path $RootDir '.gate'
$hostReport = Join-Path $gateDirectory 'native-report.json'
$previousDisposables = @{}
try {
    $sections = & $sbieIni query * 2>&1
    $boxExists = ($LASTEXITCODE -eq 0) -and (@($sections) -match "(?m)^\s*$([regex]::Escape($BoxName))\s*$").Count -gt 0
    if (-not $boxExists) {
        Write-GateMessage "Creating Sandboxie box $BoxName."
        $createExit = Invoke-External -FilePath $sbieIni -ArgumentList @('set', $BoxName, 'Enabled', 'y')
        if ($createExit -ne 0) {
            throw "Could not create Sandboxie box $BoxName (exit $createExit)."
        }
    }

    # The gate itself must remain sandboxed, but its report is the one intended
    # host artifact; without this exception it would stay in the box silo.
    $openPath = (Join-Path $gateDirectory '*')
    $openPathExit = Invoke-External -FilePath $sbieIni -ArgumentList @('set', $BoxName, 'OpenFilePath', $openPath)
    if ($openPathExit -ne 0) {
        throw "Could not expose the gate report path in $BoxName (exit $openPathExit)."
    }

    New-Item -ItemType Directory -Force -Path $gateDirectory | Out-Null
    if (Test-Path -LiteralPath $hostReport -PathType Leaf) {
        Remove-Item -LiteralPath $hostReport -Force
    }

    Clear-SandboxBox
    Write-GateMessage "Running npm run gate:native inside $BoxName."

    if (Test-Path Env:\CQB_GATE_DISPOSABLE) {
        $previousDisposables['CQB_GATE_DISPOSABLE'] = $env:CQB_GATE_DISPOSABLE
    }
    $env:CQB_GATE_DISPOSABLE = '1'

    $npmArguments = @("/box:$BoxName", $npmCommand.Source, 'run', 'gate:native')
    if (-not [string]::IsNullOrWhiteSpace($Only)) {
        $npmArguments += @('--', '--only', $Only)
    }
    $gateProcess = Start-Process -FilePath $startExe `
        -ArgumentList $npmArguments `
        -WorkingDirectory $RootDir `
        -WindowStyle Hidden `
        -PassThru `
        -Wait
    $gateExitCode = $gateProcess.ExitCode
    Write-GateMessage "Native gate exited with code $gateExitCode."

    Invoke-External -FilePath $startExe -ArgumentList @("/box:$BoxName", '/terminate') | Out-Null

    $reportAvailable = Test-Path -LiteralPath $hostReport -PathType Leaf
    if (-not $reportAvailable) {
        $sandboxReport = Get-SandboxReportCandidate
        if ($sandboxReport) {
            Copy-Item -LiteralPath $sandboxReport -Destination $hostReport -Force
            $reportAvailable = $true
            Write-GateMessage "Recovered report from the Sandboxie silo: $sandboxReport"
        }
    }

    if (-not $reportAvailable) {
        Write-Error "Native report was not produced at $hostReport."
        $gateExitCode = 1
    } else {
        try {
            $report = Get-Content -LiteralPath $hostReport -Raw | ConvertFrom-Json
            $failed = @($report.results | Where-Object { $_.status -eq 'FAIL' })
            foreach ($result in @($report.results)) {
                Write-GateMessage ("report {0}: {1} - {2}" -f $result.id, $result.status, $result.summary)
            }
            if ($failed.Count -gt 0 -and $gateExitCode -eq 0) {
                $gateExitCode = 1
            }
        } catch {
            Write-Error "Native report is not valid JSON: $($_.Exception.Message)"
            $gateExitCode = 1
        }
    }
} finally {
    if (Test-Path Env:\CQB_GATE_DISPOSABLE) {
        if ($previousDisposables.ContainsKey('CQB_GATE_DISPOSABLE')) {
            $env:CQB_GATE_DISPOSABLE = $previousDisposables['CQB_GATE_DISPOSABLE']
        } else {
            Remove-Item Env:\CQB_GATE_DISPOSABLE -ErrorAction SilentlyContinue
        }
    }

    try {
        Clear-SandboxBox
    } catch {
        Write-Warning "Post-run sandbox cleanup failed: $($_.Exception.Message)"
    }
}

exit $gateExitCode
