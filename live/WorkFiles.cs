// Copyright (c) 2026 yun-cz. Licensed under the MIT License.

using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace AxureRp9Mcp
{
    internal static class WorkFiles
    {
        public static string Require(string file, string workRoot)
        {
            if (String.IsNullOrWhiteSpace(file) || String.IsNullOrWhiteSpace(workRoot))
                throw Denied();
            try
            {
                string path = Path.GetFullPath(file);
                string root = Path.GetFullPath(workRoot).TrimEnd(Path.DirectorySeparatorChar);
                if (root.Length <= 2 || !LocalPath(root) || !LocalPath(path) ||
                    !path.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ||
                    !String.Equals(Path.GetExtension(path), ".rp", StringComparison.OrdinalIgnoreCase) ||
                    !File.Exists(path))
                    throw Denied();

                for (string component = path; component != null; component = Path.GetDirectoryName(component))
                {
                    if ((File.GetAttributes(component) & FileAttributes.ReparsePoint) != 0)
                        throw Denied();
                }
                if ((File.GetAttributes(path) & FileAttributes.ReadOnly) != 0 || !SingleLink(path))
                    throw Denied();
                return path;
            }
            catch (ArgumentException) { throw Denied(); }
            catch (IOException) { throw Denied(); }
            catch (UnauthorizedAccessException) { throw Denied(); }
            catch (NotSupportedException) { throw Denied(); }
        }

        private static bool LocalPath(string path)
        {
            return path.Length > 2 && path[1] == ':' && path.IndexOf(':', 2) < 0;
        }

        private static BridgeException Denied()
        {
            return new BridgeException("WORK_FILE_REQUIRED", "Use a writable local .rp working copy without links from the configured live work directory.");
        }

        private static bool SingleLink(string path)
        {
            // Metadata-only access works while the Axure editor holds the file open.
            const uint shareAll = 7;
            const uint openExisting = 3;
            const uint openReparsePoint = 0x00200000;
            using (SafeFileHandle handle = CreateFile(path, 0, shareAll, IntPtr.Zero, openExisting, openReparsePoint, IntPtr.Zero))
            {
                FileMetadata metadata;
                return !handle.IsInvalid && GetFileInformationByHandle(handle, out metadata) && metadata.LinkCount == 1;
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct FileMetadata
        {
            public uint Attributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME Created;
            public System.Runtime.InteropServices.ComTypes.FILETIME Accessed;
            public System.Runtime.InteropServices.ComTypes.FILETIME Modified;
            public uint Volume;
            public uint SizeHigh;
            public uint SizeLow;
            public uint LinkCount;
            public uint IndexHigh;
            public uint IndexLow;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security,
            uint mode, uint flags, IntPtr template);

        [DllImport("kernel32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileMetadata metadata);
    }
}
