// Copyright (c) 2026 yun-cz. Licensed under the MIT License.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace AxureRp9Mcp
{
    internal sealed class BridgeException : Exception
    {
        public readonly string Code;

        public BridgeException(string code, string message) : base(message)
        {
            Code = code;
        }
    }

    internal static class PipeServer
    {
        private const int MaximumRequest = 128 * 1024;
        private static readonly Encoding Utf8 = new UTF8Encoding(false, true);

        public static void Start(string pipeName, Func<Dictionary<string, object>, object> handler)
        {
            var security = new PipeSecurity();
            using (var identity = WindowsIdentity.GetCurrent())
                security.AddAccessRule(new PipeAccessRule(identity.User, PipeAccessRights.FullControl, AccessControlType.Allow));
            security.SetAccessRuleProtection(true, false);
            security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid, null), PipeAccessRights.FullControl, AccessControlType.Deny));
            security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.AnonymousSid, null), PipeAccessRights.FullControl, AccessControlType.Deny));

            var listener = new Thread(delegate() { Listen(pipeName, security, handler); });
            listener.Name = "Axure RP9 MCP pipe";
            listener.IsBackground = true;
            listener.Start();
        }

        private static void Listen(string pipeName, PipeSecurity security, Func<Dictionary<string, object>, object> handler)
        {
            var json = new JavaScriptSerializer { RecursionLimit = 24, MaxJsonLength = 4 * 1024 * 1024 };
            while (true)
            {
                try
                {
                    using (var pipe = new NamedPipeServerStream(pipeName, PipeDirection.InOut, 1,
                        PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 4096, 4096, security))
                    {
                        pipe.WaitForConnection();
                        string response = Respond(pipe, json, handler);
                        byte[] bytes = Utf8.GetBytes(response + "\n");
                        pipe.WriteAsync(bytes, 0, bytes.Length).Wait(3000);
                    }
                }
                catch (Exception exception)
                {
                    Trace.TraceError("Axure RP9 MCP pipe error: {0}", exception.GetType().Name);
                    Thread.Sleep(100);
                }
            }
        }

        private static string Respond(NamedPipeServerStream pipe, JavaScriptSerializer json, Func<Dictionary<string, object>, object> handler)
        {
            try
            {
                string message = ReadLine(pipe);
                Dictionary<string, object> request;
                try
                {
                    request = json.DeserializeObject(message) as Dictionary<string, object>;
                }
                catch (ArgumentException)
                {
                    request = null;
                }
                catch (InvalidOperationException)
                {
                    request = null;
                }
                if (request == null)
                    throw new BridgeException("INVALID_REQUEST", "Expected a JSON object.");

                return json.Serialize(new { ok = true, result = handler(request) });
            }
            catch (BridgeException exception)
            {
                return json.Serialize(new { ok = false, error = new { code = exception.Code, message = exception.Message } });
            }
            catch (Exception exception)
            {
                Trace.TraceError("Axure RP9 MCP operation error: {0}", exception.GetType().Name);
                return json.Serialize(new { ok = false, error = new { code = "EDITOR_FAILURE", message = "The editor could not complete the operation. Read the current document before retrying." } });
            }
        }

        private static string ReadLine(NamedPipeServerStream pipe)
        {
            byte[] buffer = new byte[4096];
            var watch = Stopwatch.StartNew();
            using (var bytes = new MemoryStream())
            {
                while (bytes.Length <= MaximumRequest)
                {
                    var read = pipe.ReadAsync(buffer, 0, buffer.Length);
                    int remaining = Math.Max(0, 3000 - (int)watch.ElapsedMilliseconds);
                    if (!read.Wait(remaining))
                        throw new BridgeException("INVALID_REQUEST", "Request deadline exceeded.");
                    int count = read.Result;
                    if (count == 0) break;
                    int newline = Array.IndexOf<byte>(buffer, (byte)'\n', 0, count);
                    int length = newline < 0 ? count : newline;
                    if (bytes.Length + length > MaximumRequest)
                        break;
                    bytes.Write(buffer, 0, length);
                    if (newline >= 0)
                    {
                        try { return Utf8.GetString(bytes.ToArray()).TrimEnd('\r'); }
                        catch (DecoderFallbackException) { break; }
                    }
                }
            }
            throw new BridgeException("INVALID_REQUEST", "Expected one bounded UTF-8 JSON line.");
        }
    }
}
