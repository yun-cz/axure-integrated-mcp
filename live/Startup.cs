// Copyright (c) 2026 yun-cz. Licensed under the MIT License.

using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;

[assembly: AssemblyVersion("1.0.0.0")]

namespace AxureRp9Mcp
{
    public sealed class Startup : AppDomainManager
    {
        public override void InitializeNewDomain(AppDomainSetup appDomainInfo)
        {
            if (!AppDomain.CurrentDomain.IsDefaultAppDomain() ||
                Environment.GetEnvironmentVariable("AXURE_RP9_MCP_ENABLE") != "1")
                return;

            try
            {
                using (var process = Process.GetCurrentProcess())
                {
                    string executable = process.MainModule.FileName;
                    if (!String.Equals(Path.GetFileName(executable), "AxureRP9.exe", StringComparison.OrdinalIgnoreCase) ||
                        FileVersionInfo.GetVersionInfo(executable).FileVersion != Rp9Editor.Build)
                        return;

                    // Scope the requested startup manager to this application process.
                    if (Environment.GetEnvironmentVariable("APPDOMAIN_MANAGER_TYPE") == typeof(Startup).FullName)
                    {
                        Environment.SetEnvironmentVariable("APPDOMAIN_MANAGER_ASM", null);
                        Environment.SetEnvironmentVariable("APPDOMAIN_MANAGER_TYPE", null);
                    }
                    Environment.SetEnvironmentVariable("AXURE_RP9_MCP_ENABLE", null);
                    string workRoot = Environment.GetEnvironmentVariable("AXURE_RP9_MCP_WORK_ROOT");
                    var editor = new Rp9Editor(process.Id, workRoot);
                    PipeServer.Start("AxureRp9Mcp-" + process.Id, editor.Handle);
                }
            }
            catch (Exception exception)
            {
                // Keep the application usable if the optional bridge cannot initialize.
                Trace.TraceError("Axure RP9 MCP startup failed: {0}", exception.GetType().Name);
            }
        }
    }
}
