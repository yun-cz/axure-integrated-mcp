# Copyright (c) 2026 yun-cz. Licensed under the MIT License.

param(
    [Parameter(Mandatory)][string]$AxureExe,
    [Parameter(Mandatory)][string]$WorkRoot
)

$ErrorActionPreference = 'Stop'
$build = '9.0.0.3727'
$bridge = Join-Path $PSScriptRoot 'out/AxureRp9Mcp.dll'

function Start-EditorProcess([System.IO.FileInfo]$Application, [string]$BridgePath, [string]$WorkDirectory) {
    if (-not ('AxureRp9Mcp.LauncherProcess' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

namespace AxureRp9Mcp
{
    public static class LauncherProcess
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct StartupInfo
        {
            public uint Size;
            public IntPtr Reserved, Desktop, Title;
            public uint X, Y, Width, Height, Columns, Rows, FillAttribute, Flags;
            public ushort ShowWindow, ReservedSize;
            public IntPtr ReservedData, Input, Output, Error;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ProcessInfo
        {
            public IntPtr Process, Thread;
            public uint ProcessId, ThreadId;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool CreateProcess(string application, StringBuilder commandLine,
            IntPtr processSecurity, IntPtr threadSecurity, bool inheritHandles, uint creationFlags,
            IntPtr environment, string directory, ref StartupInfo startup, out ProcessInfo process);

        [DllImport("kernel32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool CloseHandle(IntPtr handle);

        public static uint Start(string application, string directory, string environment)
        {
            const uint unicodeEnvironment = 0x400;
            var startup = new StartupInfo { Size = (uint)Marshal.SizeOf(typeof(StartupInfo)) };
            var commandLine = new StringBuilder("\"" + application + "\"");
            IntPtr environmentBlock = Marshal.StringToHGlobalUni(environment);
            try
            {
                ProcessInfo child;
                // Closing the launcher's stdio must not depend on the editor exiting.
                if (!CreateProcess(application, commandLine, IntPtr.Zero, IntPtr.Zero, false,
                    unicodeEnvironment, environmentBlock, directory, ref startup, out child))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                CloseHandle(child.Thread);
                CloseHandle(child.Process);
                return child.ProcessId;
            }
            finally { Marshal.FreeHGlobal(environmentBlock); }
        }
    }
}
'@
    }

    $childEnvironment = [System.Environment]::GetEnvironmentVariables()
    $childEnvironment['APPDOMAIN_MANAGER_ASM'] = [System.Reflection.AssemblyName]::GetAssemblyName($BridgePath).FullName
    $childEnvironment['APPDOMAIN_MANAGER_TYPE'] = 'AxureRp9Mcp.Startup'
    $childEnvironment['AXURE_RP9_MCP_ENABLE'] = '1'
    $childEnvironment['AXURE_RP9_MCP_WORK_ROOT'] = $WorkDirectory
    $environmentEntries = [string[]]@($childEnvironment.Keys | ForEach-Object { "$_=$($childEnvironment[$_])" })
    [Array]::Sort($environmentEntries, [StringComparer]::OrdinalIgnoreCase)
    $environmentBlock = ($environmentEntries -join [char]0) + [char]0
    [AxureRp9Mcp.LauncherProcess]::Start($Application.FullName, $Application.DirectoryName, $environmentBlock)
}

function Assert-LocalPath($Item) {
    if ($Item.FullName -notmatch '^[A-Za-z]:\\' -or $Item.FullName.Substring(2).Contains(':')) {
        throw 'Use a local Windows path.'
    }
    for ($current = $Item; $null -ne $current;) {
        if ($current.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
            throw "A junction or symbolic link is not supported here: $($current.FullName)"
        }
        $current = if ($current -is [System.IO.FileInfo]) { $current.Directory } else { $current.Parent }
    }
}

function Get-BridgeHash([string]$Path) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $stream = [System.IO.File]::OpenRead($Path)
    try {
        [System.BitConverter]::ToString($sha.ComputeHash($stream))
    } finally {
        $stream.Dispose()
        $sha.Dispose()
    }
}

$application = Get-Item -LiteralPath $AxureExe
$root = Get-Item -LiteralPath $WorkRoot
if ($application -isnot [System.IO.FileInfo] -or
    $application.Name -ne 'AxureRP9.exe' -or $application.VersionInfo.FileVersion -ne $build) {
    throw "Select the installed AxureRP9.exe with file version $build."
}
if ($root -isnot [System.IO.DirectoryInfo] -or !$root.Parent) {
    throw 'Select an existing prototype work directory.'
}
Assert-LocalPath $application
Assert-LocalPath $root
if (!(Test-Path -LiteralPath $bridge -PathType Leaf)) {
    throw 'Run live/Build.ps1 to build the bridge.'
}

$mutex = [System.Threading.Mutex]::new($false, 'Local\AxureRp9McpLaunch')
$locked = $false
try {
    try {
        $locked = $mutex.WaitOne(0)
    } catch [System.Threading.AbandonedMutexException] {
        $locked = $true
    }
    if (!$locked) { throw 'Another bridge launch is in progress.' }
    if (Get-Process -Name 'AxureRP9' -ErrorAction SilentlyContinue) {
        throw 'Axure RP9 is already running. Save and close it before starting the bridge.'
    }

    $probeDirectory = Join-Path $application.DirectoryName 'AxureRp9Mcp'
    $rootDll = Join-Path $application.DirectoryName 'AxureRp9Mcp.dll'
    if (Test-Path -LiteralPath $rootDll) {
        throw 'An assembly with the bridge name already exists alongside the Axure executable.'
    }
    $null = [System.IO.Directory]::CreateDirectory($probeDirectory)
    Assert-LocalPath (Get-Item -LiteralPath $probeDirectory -Force)
    $probeDll = Join-Path $probeDirectory 'AxureRp9Mcp.dll'
    if (Test-Path -LiteralPath $probeDll) {
        Assert-LocalPath (Get-Item -LiteralPath $probeDll -Force)
        if ((Get-BridgeHash $probeDll) -ne (Get-BridgeHash $bridge)) {
            throw "A different bridge exists at $probeDll. Close Axure and remove that bridge file before upgrading."
        }
    } else {
        [System.IO.File]::Copy($bridge, $probeDll, $false)
    }

    $editorProcessId = Start-EditorProcess $application $probeDll $root.FullName
    [ordered]@{ pid = $editorProcessId; build = $build } | ConvertTo-Json -Compress
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
