// Copyright (c) 2026 yun-cz. Licensed under the MIT License.

using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Linq;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;

namespace AxureRp9Mcp
{
    internal sealed class Rp9Editor
    {
        public const string Build = "9.0.0.3727";
        private static readonly string[] Operations = { "status", "document", "set_text", "move", "undo", "redo", "save", "open" };
        private const BindingFlags Members = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.Static;
        private readonly int pid;
        private readonly string workRoot;
        private object activeClient;
        private object activeDocument;
        private string activePath;
        private string documentId;
        private bool editorOperation;

        public Rp9Editor(int pid, string workRoot)
        {
            this.pid = pid;
            this.workRoot = workRoot;
        }

        public object Handle(Dictionary<string, object> request)
        {
            string operation = StringArgument(request, "op");
            if (!Operations.Contains(operation))
                throw new BridgeException("OPERATION_UNSUPPORTED", "This RP9 build does not expose the requested operation.");

            if (operation == "status")
            {
                bool ready;
                try { ready = (bool)OnUi(delegate { return Client() != null; }, 700); }
                catch (BridgeException) { ready = false; }
                return new { build = Build, pid = pid, capabilities = ready ? Operations : new[] { "status" }, ready = ready };
            }
            return OnUi(delegate { return HandleOnUi(operation, request); }, 7500);
        }

        private object OnUi(Func<object> action, int timeout)
        {
            Type platform = LoadedType("Platform", "Axure.Platform.AxPlatform");
            object services = platform == null ? null : Property(platform, null, "Services");
            if (services == null)
                throw new BridgeException("EDITOR_STARTING", "Axure's editor is starting. Query its status and try again.");

            MethodInfo dispatch = services.GetType().GetMethods(Members)
                .Single(method => method.Name == "InvokeUiAction" && MatchesDispatch(method));
            var completion = new TaskCompletionSource<object>();
            int lease = 0;
            Action callback = delegate
            {
                if (Interlocked.CompareExchange(ref lease, 1, 0) != 0) return;
                try { completion.SetResult(action()); }
                catch (Exception exception)
                {
                    Exception cause = exception is TargetInvocationException && exception.InnerException != null
                        ? exception.InnerException : exception;
                    if (cause is BridgeException) completion.SetException(cause);
                    else completion.SetException(new BridgeException("EDITOR_FAILURE",
                        "Axure could not complete this operation (" + cause.GetType().Name + "). Read the active document again before retrying."));
                }
            };
            Delegate uiCallback = Delegate.CreateDelegate(dispatch.GetParameters()[0].ParameterType, callback.Target, callback.Method);
            try { dispatch.Invoke(services, new object[] { uiCallback, false }); }
            catch (TargetInvocationException)
            {
                Interlocked.CompareExchange(ref lease, 2, 0);
                throw new BridgeException("EDITOR_STARTING", "The Axure editor window is not ready.");
            }
            if (!((IAsyncResult)completion.Task).AsyncWaitHandle.WaitOne(timeout))
            {
                if (Interlocked.CompareExchange(ref lease, 2, 0) == 0)
                    throw new BridgeException("EDITOR_BUSY", "The Axure editor did not accept the operation before the deadline.");
                throw new BridgeException("EDITOR_RUNNING", "Axure accepted the operation and is still running it. Read the active document before retrying.");
            }
            return completion.Task.GetAwaiter().GetResult();
        }

        private static bool MatchesDispatch(MethodInfo method)
        {
            ParameterInfo[] parameters = method.GetParameters();
            return parameters.Length == 2 && parameters[0].ParameterType.Name == "AxAction" &&
                parameters[1].ParameterType == typeof(bool) && method.ReturnType == typeof(void);
        }

        private object HandleOnUi(string operation, Dictionary<string, object> request)
        {
            if (editorOperation)
                throw new BridgeException("EDITOR_BUSY", "An Axure editor operation is still running.");

            object client = Client();
            if (client == null)
                throw new BridgeException("EDITOR_STARTING", "Axure has no active editor window.");
            if ((bool)Property(client, "IsOpOrOpenInProgress"))
                throw new BridgeException("EDITOR_BUSY", "Axure is opening a document or finishing an editor operation.");

            RefreshDocument(client);
            if (operation == "document") return Snapshot(client);

            Type platform = LoadedType("Platform", "Axure.Platform.AxPlatform");
            if (Property(platform, null, "CurrentModalWindow") != null ||
                (bool)Property(client, "IsEditingText") || (bool)Property(client, "IsContextMenuOpen"))
                throw new BridgeException("EDITOR_BUSY", "Close Axure's current dialog, text editor or context menu before sending an edit.");

            editorOperation = true;
            try
            {
                if (operation == "open") return Open(client, request);
                RequireDocument(request);
                WorkFiles.Require(activePath, workRoot);
                switch (operation)
                {
                    case "set_text":
                    case "move":
                        return EditWidget(client, operation, request);
                    case "undo":
                        return History(client, "Undo");
                    case "redo":
                        return History(client, "Redo");
                    case "save":
                        return Save(client);
                    default:
                        throw new BridgeException("OPERATION_UNSUPPORTED", "No editor operation matches this request.");
                }
            }
            finally { editorOperation = false; }
        }

        private object Open(object client, Dictionary<string, object> request)
        {
            string path = WorkFiles.Require(StringArgument(request, "path"), workRoot);
            if (String.Equals(path, activePath, StringComparison.OrdinalIgnoreCase)) return Snapshot(client);
            if ((bool)Property(client, "HasUnsavedChanges"))
                throw new BridgeException("UNSAVED_DOCUMENT", "Save the current Axure document before opening another working copy.");

            Method(client.GetType(), "OpenDocument", typeof(void), false, typeof(string), typeof(bool))
                .Invoke(client, new object[] { path, false });
            object openedClient = Client();
            if (openedClient == null)
                throw new BridgeException("OPEN_NOT_CONFIRMED", "Axure did not report an active document after opening the working copy.");
            RefreshDocument(openedClient);
            if (!String.Equals(path, activePath, StringComparison.OrdinalIgnoreCase))
                throw new BridgeException("OPEN_NOT_CONFIRMED", "Axure did not activate the requested working copy.");
            return Snapshot(openedClient);
        }

        private object Save(object client)
        {
            if ((bool)Property(client, "HasUnsavedChanges"))
            {
                object command = Property(Property(client, "GlobalCommands"), "FileSave");
                object info = Property(command, "Info");
                info.GetType().GetProperty("Value", Members).SetValue(info, true, null);
                RefreshDocument(client);
                if ((bool)Property(client, "HasUnsavedChanges"))
                    throw new BridgeException("SAVE_NOT_CONFIRMED", "Axure still reports unsaved changes. Check the active document before retrying.");
                WorkFiles.Require(activePath, workRoot);
            }
            return Snapshot(client);
        }

        private object History(object client, string name)
        {
            object command = Property(Property(client, "GlobalCommands"), name);
            if (!(bool)Property(command, "Enabled"))
                throw new BridgeException("HISTORY_EMPTY", "The current Axure page has no available " + name.ToLowerInvariant() + " entry.");
            Method(client.GetType(), name, typeof(void), false).Invoke(client, null);
            RefreshDocument(client);
            return Snapshot(client);
        }

        private object EditWidget(object client, string operation, Dictionary<string, object> request)
        {
            object page = CurrentPage(client);
            string pageId = PageId(page);
            if (!EqualGuid(pageId, StringArgument(request, "pageId")))
                throw new BridgeException("PAGE_CHANGED", "Read the active page again before editing it.");
            string widgetId = StringArgument(request, "widgetId");
            object widget = Widgets(client).SingleOrDefault(item => EqualGuid(WidgetId(item), widgetId));
            if (widget == null)
                throw new BridgeException("WIDGET_NOT_FOUND", "The requested widget is no longer present on the active canvas.");
            if ((bool)Property(widget, "IsLocked"))
                throw new BridgeException("WIDGET_LOCKED", "The target widget is locked in Axure.");

            object editor = Property(client, "Editor");
            bool changed = operation == "set_text"
                ? SetText(editor, widget, StringArgument(request, "text"))
                : Move(editor, widget, Coordinate(request, "x"), Coordinate(request, "y"));
            return new { documentId = documentId, pageId = pageId, widget = Widget(widget), changed = changed };
        }

        private static bool SetText(object editor, object widget, string replacement)
        {
            if (replacement.Length > 2000 || replacement.Any(Char.IsControl))
                throw new BridgeException("INVALID_TEXT", "Use a single line of up to 2,000 characters.");
            if (String.Equals((string)Property(widget, "Text"), replacement, StringComparison.Ordinal)) return false;
            object text = Property(widget, "AttributedString");
            if (text == null || ((IEnumerable)Property(text, "Runs")).Cast<object>().Count() != 1 ||
                (int)Property(text, "NumberOfLines") != 1 ||
                (bool)Method(text.GetType(), "HasLink", typeof(bool), false).Invoke(text, null))
                throw new BridgeException("TEXT_UNSUPPORTED", "Use a widget with one plain text run and no inline links.");

            Type attributed = text.GetType();
            Type widgetBase = NativeType("Model", "k6");
            Type editType = NativeType("Model", "qw");
            Type editFactory = NativeType("Client", "g1");
            object clone = Method(attributed, "Clone", attributed, false).Invoke(text, null);
            attributed.GetProperty("Text", Members).SetValue(clone, replacement, null);
            object edit = Method(editFactory, "a", editType, true, widgetBase, attributed)
                .Invoke(null, new[] { widget, clone });
            if (edit == null || !(bool)Method(editor.GetType(), "a", typeof(bool), false, editType, typeof(bool))
                .Invoke(editor, new[] { edit, true }) ||
                !String.Equals((string)Property(widget, "Text"), replacement, StringComparison.Ordinal))
                throw new BridgeException("TEXT_NOT_CONFIRMED", "Axure did not report the requested text after applying the editor transaction.");
            return true;
        }

        private static bool Move(object editor, object widget, double x, double y)
        {
            double dx = x - (double)Property(widget, "X");
            double dy = y - (double)Property(widget, "Y");
            if (dx == 0 && dy == 0) return false;
            Type widgetBase = NativeType("Model", "k6");
            Type point = widgetBase.GetProperty("Location", Members).PropertyType;
            Type set = NativeType("Core", "Axure.Linq.Collections.AxSet`1").MakeGenericType(widgetBase);
            Array items = Array.CreateInstance(widgetBase, 1);
            items.SetValue(widget, 0);
            object selection = Activator.CreateInstance(set, new object[] { items });
            object delta = Activator.CreateInstance(point, new object[] { dx, dy });
            Method(editor.GetType(), "a", typeof(void), false, set, point, typeof(bool), typeof(bool))
                .Invoke(editor, new[] { selection, delta, true, false });
            if (Math.Abs(x - (double)Property(widget, "X")) > 0.001 || Math.Abs(y - (double)Property(widget, "Y")) > 0.001)
                throw new BridgeException("POSITION_NOT_CONFIRMED", "Read the current position. Axure did not report the requested coordinates.");
            return true;
        }

        private static double Coordinate(Dictionary<string, object> request, string name)
        {
            object raw;
            if (!request.TryGetValue(name, out raw) ||
                !(raw is int || raw is long || raw is decimal || raw is double))
                throw new BridgeException("INVALID_COORDINATE", "Specify finite numeric x and y values.");
            double value = Convert.ToDouble(raw, CultureInfo.InvariantCulture);
            if (Double.IsNaN(value) || Double.IsInfinity(value) || Math.Abs(value) > 1000000)
                throw new BridgeException("INVALID_COORDINATE", "Coordinates support values from -1000000 to 1000000.");
            return value;
        }

        private void RequireDocument(Dictionary<string, object> request)
        {
            if (activeDocument == null || documentId != StringArgument(request, "documentId"))
                throw new BridgeException("DOCUMENT_CHANGED", "Read the active document again before sending edits.");
        }

        private void RefreshDocument(object client)
        {
            object file = Property(client, "CurrentFile");
            object document = file == null ? null : Property(client, "Document");
            string path = file == null ? null : (string)Method(file.GetType(), "c", typeof(string), false).Invoke(file, null);
            if (!ReferenceEquals(activeClient, client) || !ReferenceEquals(activeDocument, document) ||
                !String.Equals(activePath, path, StringComparison.OrdinalIgnoreCase))
                documentId = Guid.NewGuid().ToString("D");
            activeClient = client;
            activeDocument = document;
            activePath = path;
        }

        private object Snapshot(object client)
        {
            object page = CurrentPage(client);
            return new
            {
                documentId = documentId,
                path = activePath,
                dirty = (bool)Property(client, "HasUnsavedChanges"),
                pageId = page == null ? null : PageId(page),
                pageName = page == null ? null : PageName(page),
                widgets = page == null ? new object[0] : Widgets(client).Select(Widget).ToArray()
            };
        }

        private static object Client()
        {
            Type type = LoadedType("Client", "Axure.Client.UbiquityClientForm");
            return type == null ? null : Property(type, null, "ActiveClient");
        }

        private static object CurrentPage(object client)
        {
            object outer = Property(client, "OuterObject");
            // Other Axure tabs can expose a diagram without exposing a page in the project.
            Type pageType = LoadedType("Model", "ox");
            return outer != null && pageType != null && pageType.IsInstanceOfType(outer) ? outer : null;
        }

        private static string PageName(object page)
        {
            try
            {
                return (string)Method(NativeType("Platform", "rs"), "md", typeof(string), false).Invoke(page, null);
            }
            catch (TargetInvocationException exception)
            {
                if (!(exception.InnerException is NullReferenceException) &&
                    !(exception.InnerException is KeyNotFoundException)) throw;
                return null;
            }
        }

        private static string PageId(object page)
        {
            if (page == null) return null;
            return ((Guid)Method(NativeType("Platform", "rs"), "i", typeof(Guid), false).Invoke(page, null)).ToString("D");
        }

        private static string WidgetId(object widget)
        {
            return ((Guid)Method(NativeType("Platform", "kx"), "a", typeof(Guid), false).Invoke(widget, null)).ToString("D");
        }

        private static bool EqualGuid(string a, string b)
        {
            return a != null && String.Equals(a, b, StringComparison.OrdinalIgnoreCase);
        }

        private static IEnumerable<object> Widgets(object client)
        {
            object diagram = Property(client, "CurrentDiagram");
            return diagram == null ? Enumerable.Empty<object>() : ((IEnumerable)Property(diagram, "PlacedObjects")).Cast<object>();
        }

        private static object Widget(object widget)
        {
            return new
            {
                widgetId = WidgetId(widget),
                name = Property(widget, "Name"),
                type = Property(widget, "FriendlyTypeName"),
                text = Property(widget, "Text"),
                x = Property(widget, "X"),
                y = Property(widget, "Y"),
                width = Property(widget, "Width"),
                height = Property(widget, "Height"),
                locked = Property(widget, "IsLocked")
            };
        }

        private static string StringArgument(Dictionary<string, object> request, string name)
        {
            object value;
            if (request.TryGetValue(name, out value) && value is string) return (string)value;
            throw new BridgeException("INVALID_REQUEST", "Supply a string for " + name + ".");
        }

        private static Type LoadedType(string assembly, string name)
        {
            Assembly match = AppDomain.CurrentDomain.GetAssemblies()
                .FirstOrDefault(item => item.GetName().Name == assembly);
            return match == null ? null : match.GetType(name, false);
        }

        private static Type NativeType(string assembly, string name)
        {
            Type type = LoadedType(assembly, name);
            if (type == null) throw new TypeLoadException(assembly + ": " + name);
            return type;
        }

        private static object Property(object instance, string name)
        {
            return Property(instance.GetType(), instance, name);
        }

        private static object Property(Type type, object instance, string name)
        {
            for (Type current = type; current != null; current = current.BaseType)
            {
                PropertyInfo property = current.GetProperty(name, Members | BindingFlags.DeclaredOnly);
                if (property == null) continue;
                try { return property.GetValue(instance, null); }
                catch (TargetInvocationException exception)
                {
                    string cause = (exception.InnerException ?? exception).GetType().Name;
                    throw new BridgeException("EDITOR_READ_FAILED", "Axure could not read " + name + " (" + cause + ").");
                }
            }
            throw new BridgeException("EDITOR_BINDING_MISSING", "The active Axure editor does not expose " + name + ".");
        }

        private static MethodInfo Method(Type type, string name, Type returns, bool isStatic, params Type[] parameters)
        {
            for (Type current = type; current != null; current = current.BaseType)
            {
                MethodInfo found = current.GetMethods(Members | BindingFlags.DeclaredOnly)
                    .SingleOrDefault(method => method.Name == name && method.ReturnType == returns &&
                        method.IsStatic == isStatic &&
                        method.GetParameters().Select(parameter => parameter.ParameterType).SequenceEqual(parameters));
                if (found != null) return found;
            }
            throw new MissingMethodException(type.FullName, name);
        }
    }
}
