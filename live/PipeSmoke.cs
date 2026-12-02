// Copyright (c) 2026 yun-cz. Licensed under the MIT License.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Web.Script.Serialization;

namespace AxureRp9Mcp
{
    internal static class PipeSmoke
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

        public static int Main()
        {
            string pipeName = "AxureRp9Mcp-Smoke-" + Process.GetCurrentProcess().Id;
            PipeServer.Start(pipeName, delegate(Dictionary<string, object> request)
            {
                if (request.ContainsKey("op") && (string)request["op"] == "status")
                    return new { build = "smoke", text = "词法分析" };
                throw new BridgeException("OP_UNSUPPORTED", "The operation is unavailable.");
            });

            var status = Send(pipeName, "{\"op\":\"status\"}");
            Check((bool)status["ok"], "status must succeed");
            var result = (Dictionary<string, object>)status["result"];
            Check((string)result["text"] == "词法分析", "text must round-trip as UTF-8");
            Check(ErrorCode(Send(pipeName, "[1]")) == "INVALID_REQUEST", "array must be rejected");
            Check(ErrorCode(Send(pipeName, "{broken}")) == "INVALID_REQUEST", "malformed JSON must be rejected");
            Check(ErrorCode(Send(pipeName, "{\"op\":\"exec\"}")) == "OP_UNSUPPORTED", "unknown operation must fail");
            Check((bool)Send(pipeName, "{\"op\":\"status\"}")["ok"], "bad requests must not stop the server");

            string root = Path.Combine(Path.GetTempPath(), "axure-mcp-path-smoke-" + Process.GetCurrentProcess().Id);
            Directory.CreateDirectory(root);
            string child = Path.Combine(root, "测试.rp");
            try
            {
                File.WriteAllText(child, "test fixture");
                Check(WorkFiles.Require(child, root) == child, "RP work copy must be accepted");
                ExpectPathError(Path.Combine(root, "..", "original.rp"), root);
                ExpectPathError(child + ":stream", root);
                ExpectPathError(child, null);
            }
            finally
            {
                File.Delete(child);
                Directory.Delete(root);
            }

            Console.WriteLine("PASS: named pipe UTF-8, invalid request handling, recovery, and work file scope");
            return 0;
        }

        private static Dictionary<string, object> Send(string pipeName, string data)
        {
            var utf8 = new UTF8Encoding(false, true);
            using (var pipe = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut))
            {
                pipe.Connect(3000);
                byte[] payload = utf8.GetBytes(data + "\n");
                pipe.Write(payload, 0, payload.Length);
                using (var reader = new StreamReader(pipe, utf8))
                    return Json.Deserialize<Dictionary<string, object>>(reader.ReadLine());
            }
        }

        private static string ErrorCode(Dictionary<string, object> response)
        {
            Check(!(bool)response["ok"], "expected an error");
            return (string)((Dictionary<string, object>)response["error"])["code"];
        }

        private static void ExpectPathError(string file, string root)
        {
            try { WorkFiles.Require(file, root); }
            catch (BridgeException exception)
            {
                Check(exception.Code == "WORK_FILE_REQUIRED", "expected a work file scope error");
                return;
            }
            throw new Exception("protected file was accepted: " + file);
        }

        private static void Check(bool condition, string message)
        {
            if (!condition) throw new Exception(message);
        }
    }
}
