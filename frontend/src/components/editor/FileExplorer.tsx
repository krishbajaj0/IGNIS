import { useEditorStore } from "@/store/editorStore";
import { useMemo, useRef, useState } from "react";
import { FolderPlus, FilePlus2, RefreshCw, ChevronsUpDown, Trash2 } from "lucide-react";
import { useFileTree } from "@/components/editor/useFileTree";
import FileTreeNode from "@/components/editor/FileTreeNode";
import { getLanguageFromExtension } from "@/components/editor/fileExplorerUtils";
import { getStarterTemplate } from "@/components/editor/fileTemplates";
import { api } from "@/lib/api";
import { socket } from "@/lib/socket";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

const OBJECT_ID_RE = /^[a-fA-F0-9]{24}$/;

const getExt = (name: string) => {
  const parts = name.split(".");
  return parts.length < 2 ? "txt" : parts[parts.length - 1].toLowerCase();
};

export default function FileExplorer() {
  const {
    files,
    openFile,
    createFile,
    createFolder,
    addRemoteNode,
    syncRoomFiles,
    setPendingSelection,
    renameNode,
    deleteNode,
    refreshFiles,
    activeFileId,
    roomDbId,
    roomCode,
    roomRole,
  } = useEditorStore();
  const submittingCreateRef = useRef(false);
  const submittingRenameRef = useRef(false);
  const tree = useFileTree(files);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
  const [creatingType, setCreatingType] = useState<"file" | "folder" | null>(null);
  const [creatingName, setCreatingName] = useState("");
  const [selectedItem, setSelectedItem] = useState<{ id: string; type: "file" | "folder" } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renamingName, setRenamingName] = useState("");
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  const activeFileParentId = useMemo(() => {
    const active = files.find((item) => item.id === activeFileId);
    return active?.parentId ?? null;
  }, [activeFileId, files]);

  const selectedFile = selectedItem?.type === "file" ? files.find((item) => item.id === selectedItem.id) : null;
  const createTargetParentId =
    selectedItem?.type === "folder"
      ? selectedItem.id
      : selectedItem?.type === "file"
        ? selectedFile?.parentId ?? null
        : null;
  const pendingDeleteNode = pendingDeleteId
    ? files.find((file) => file.id === pendingDeleteId) || null
    : null;

  const toggleFolder = (id: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const startCreate = (type: "file" | "folder", parentId: string | null) => {
    setCreatingType(type);
    if (parentId) {
      setExpandedFolders((prev) => {
        const next = new Set(prev);
        next.add(parentId);
        return next;
      });
    }
    if (parentId) {
      const parentNode = files.find((node) => node.id === parentId);
      if (parentNode) {
        setSelectedItem({ id: parentNode.id, type: parentNode.type });
      }
    }
    setCreatingName("");
    setRenamingId(null);
    setRenamingName("");
  };

  const cancelCreate = () => {
    setCreatingType(null);
    setCreatingName("");
  };

  const notifyRoomFilesUpdated = () => {
    if (roomCode && socket.connected) {
      socket.emit("files-updated", { roomId: roomCode });
    }
  };

  const submitCreate = async () => {
    if (!creatingType || submittingCreateRef.current) return;
    const trimmed = creatingName.trim();
    if (!trimmed) return;

    const duplicate = files.some(
      (file) =>
        file.parentId === createTargetParentId &&
        file.name.toLowerCase() === trimmed.toLowerCase()
    );
    if (duplicate) {
      toast.error("A file or folder with this name already exists.");
      return;
    }

    if (roomDbId) {
      if (roomRole === "viewer") {
        toast.error("Viewer role cannot modify files.");
        cancelCreate();
        return;
      }
      submittingCreateRef.current = true;
      const typeToCreate = creatingType;
      const parentId =
        createTargetParentId && OBJECT_ID_RE.test(createTargetParentId)
          ? createTargetParentId
          : null;
      cancelCreate();
      try {
        const template =
          typeToCreate === "file"
            ? getStarterTemplate(trimmed, getLanguageFromExtension(getExt(trimmed)))
            : { content: "", selection: undefined, warning: undefined };
        const created = await api.createFile({
          name: trimmed,
          type: typeToCreate,
          content: template.content,
          language:
            typeToCreate === "file"
              ? getLanguageFromExtension(getExt(trimmed))
              : undefined,
          parentId,
          roomId: roomDbId,
        });
        const newId = addRemoteNode(created);
        if (parentId) {
          setExpandedFolders((prev) => {
            const next = new Set(prev);
            next.add(parentId);
            return next;
          });
        }
        if (typeToCreate === "file" && newId) {
          setSelectedItem({ id: newId, type: "file" });
          if (template.selection) {
            setPendingSelection(newId, template.selection);
          }
          if (template.warning) {
            toast.warning(template.warning);
          }
        }
        notifyRoomFilesUpdated();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Failed to create item.");
      } finally {
        submittingCreateRef.current = false;
      }
      return;
    }

    const result =
      creatingType === "file"
        ? createFile(trimmed, createTargetParentId)
        : createFolder(trimmed, createTargetParentId);

    if (!result.ok) {
      if (result.error) toast.error(result.error);
      return;
    }
    if (result.warning) {
      toast.warning(result.warning);
    }
    if (createTargetParentId) {
      setExpandedFolders((prev) => {
        const next = new Set(prev);
        next.add(createTargetParentId);
        return next;
      });
    }
    if (creatingType === "file" && result.id) {
      openFile(result.id);
      setSelectedItem({ id: result.id, type: "file" });
    }
    cancelCreate();
  };

  const startRename = (id: string) => {
    if (roomDbId && roomRole === "viewer") {
      toast.error("Viewer role cannot rename files.");
      return;
    }
    const node = files.find((item) => item.id === id);
    if (!node) return;
    setRenamingId(id);
    setRenamingName(node.name);
    setCreatingType(null);
    setCreatingName("");
  };

  const cancelRename = () => {
    setRenamingId(null);
    setRenamingName("");
  };

  const submitRename = async () => {
    if (!renamingId || submittingRenameRef.current) return;
    const trimmed = renamingName.trim();
    const target = files.find((node) => node.id === renamingId);
    if (!target) {
      cancelRename();
      return;
    }
    if (!trimmed) {
      toast.error("Name is required.");
      return;
    }
    if (trimmed === "." || trimmed === "..") {
      toast.error('Name cannot be "." or "..".');
      return;
    }
    if (/[\\/]/.test(trimmed)) {
      toast.error("Name cannot contain path separators (/ or \\).");
      return;
    }
    if (trimmed === target.name) {
      cancelRename();
      return;
    }
    const duplicate = files.some(
      (node) =>
        node.id !== renamingId &&
        node.parentId === target.parentId &&
        node.name.toLowerCase() === trimmed.toLowerCase()
    );
    if (duplicate) {
      toast.error("A file or folder with this name already exists.");
      return;
    }

    if (roomDbId && OBJECT_ID_RE.test(renamingId)) {
      if (roomRole === "viewer") {
        toast.error("Viewer role cannot rename files.");
        cancelRename();
        return;
      }
      submittingRenameRef.current = true;
      const targetId = renamingId;
      const extChanged = target.type === "file" && getExt(trimmed) !== getExt(target.name);
      cancelRename();
      try {
        await api.updateFile({
          fileId: targetId,
          name: trimmed,
          ...(extChanged ? { language: getLanguageFromExtension(getExt(trimmed)) } : {}),
        });
        renameNode(targetId, trimmed);
        notifyRoomFilesUpdated();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Failed to rename item.");
      } finally {
        submittingRenameRef.current = false;
      }
      return;
    }

    const result = renameNode(renamingId, trimmed);
    if (!result.ok) {
      if (result.error) toast.error(result.error);
      return;
    }
    if (result.warning) {
      toast.warning(result.warning);
    }
    cancelRename();
  };

  const isReadOnly = Boolean(roomDbId && roomRole === "viewer");

  const requestDeleteNode = (id: string) => {
    if (isReadOnly) {
      toast.error("Viewer role cannot delete files.");
      return;
    }
    setPendingDeleteId(id);
  };

  const confirmDeleteNode = async () => {
    if (!pendingDeleteId) return;
    const targetId = pendingDeleteId;
    setPendingDeleteId(null);

    if (roomDbId && OBJECT_ID_RE.test(targetId)) {
      if (roomRole === "viewer") {
        toast.error("Viewer role cannot delete files.");
        return;
      }
      try {
        await api.deleteFile({ fileId: targetId });
        deleteNode(targetId);
        if (selectedItem?.id === targetId) setSelectedItem(null);
        notifyRoomFilesUpdated();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Failed to delete item.");
      }
      return;
    }

    deleteNode(targetId);
    if (selectedItem?.id === targetId) setSelectedItem(null);
  };

  const refreshExplorer = async () => {
    setCreatingType(null);
    setCreatingName("");
    setRenamingId(null);
    setRenamingName("");
    setPendingDeleteId(null);

    if (roomDbId) {
      try {
        const remoteFiles = await api.getFiles({ roomId: roomDbId });
        syncRoomFiles(Array.isArray(remoteFiles) ? remoteFiles : []);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Failed to refresh room files.");
      }
      return;
    }

    refreshFiles();
  };

  const handleNodeDeletedLocally = (id: string) => {
    if (selectedItem?.id === id) setSelectedItem(null);
  };

  return (
    <div
      tabIndex={0}
      className="p-3 text-sm h-full outline-none"
      onKeyDown={(event) => {
        if (event.repeat) return;
        const target = event.target as HTMLElement | null;
        const isEditableTarget = Boolean(
          target?.closest(
            'input, textarea, [contenteditable="true"], .monaco-editor, [role="dialog"], [role="alertdialog"]'
          )
        );
        if (isEditableTarget) return;

        if (event.key === "F2" && !renamingId && !creatingType && !pendingDeleteId) {
          const targetId = selectedItem?.id || activeFileId;
          if (targetId) {
            event.preventDefault();
            startRename(targetId);
          }
          return;
        }
        if (
          event.key === "Delete" &&
          !renamingId &&
          !creatingType &&
          !pendingDeleteId &&
          selectedItem?.id
        ) {
          event.preventDefault();
          requestDeleteNode(selectedItem.id);
        }
      }}
      onClick={() => {
        setSelectedItem(null);
        cancelCreate();
        cancelRename();
      }}
    >
      <div className="flex justify-between items-center mb-3">
        <span className="text-xs font-mono tracking-widest uppercase text-muted-foreground">Files</span>
        <div className="flex items-center gap-1">
          <button
            onClick={(event) => {
              event.stopPropagation();
              startCreate("file", createTargetParentId);
            }}
            className="p-1 rounded hover:bg-ignis-surface-hover text-muted-foreground hover:text-foreground transition-colors"
            title="New File"
          >
            <FilePlus2 className="w-4 h-4" />
          </button>
          <button
            onClick={(event) => {
              event.stopPropagation();
              startCreate("folder", createTargetParentId);
            }}
            className="p-1 rounded hover:bg-ignis-surface-hover text-muted-foreground hover:text-foreground transition-colors"
            title="New Folder"
          >
            <FolderPlus className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!selectedItem || isReadOnly}
            aria-label="Delete selected item"
            title={
              isReadOnly
                ? "Viewer role cannot delete files"
                : !selectedItem
                  ? "Select a file or folder to delete"
                  : "Delete selected item"
            }
            onClick={(event) => {
              event.stopPropagation();
              if (selectedItem?.id) {
                requestDeleteNode(selectedItem.id);
              }
            }}
            className="p-1 rounded hover:bg-ignis-surface-hover text-muted-foreground hover:text-destructive transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
          >
            <Trash2 className="w-4 h-4" />
          </button>
          <button
            onClick={(event) => {
              event.stopPropagation();
              setExpandedFolders(new Set());
            }}
            className="p-1 rounded hover:bg-ignis-surface-hover text-muted-foreground hover:text-foreground transition-colors"
            title="Collapse All"
          >
            <ChevronsUpDown className="w-4 h-4" />
          </button>
          <button
            onClick={(event) => {
              event.stopPropagation();
              refreshExplorer();
            }}
            className="p-1 rounded hover:bg-ignis-surface-hover text-muted-foreground hover:text-foreground transition-colors"
            title="Refresh Explorer"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="space-y-0.5" onClick={(event) => event.stopPropagation()}>
        {createTargetParentId === null && creatingType !== null && (
          <div className="px-2 py-1">
            <input
              autoFocus
              value={creatingName}
              onChange={(event) => setCreatingName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") submitCreate();
                if (event.key === "Escape") cancelCreate();
              }}
              onBlur={() => {
                if (creatingName.trim()) submitCreate();
                else cancelCreate();
              }}
              placeholder={creatingType === "file" ? "index.ts" : "folder-name"}
              className="w-full h-7 rounded border border-primary bg-background px-2 text-xs font-mono"
            />
          </div>
        )}
        {tree.map((node) => (
          <FileTreeNode
            key={node.id}
            node={node}
            activeFileId={activeFileId}
            selectedNodeId={selectedItem?.id || null}
            expandedFolders={expandedFolders}
            onToggleFolder={toggleFolder}
            onSelectFolder={(id) => setSelectedItem({ id, type: "folder" })}
            onSelectFile={(id) => setSelectedItem({ id, type: "file" })}
            onOpenFile={(id) => {
              openFile(id);
              setSelectedItem({ id, type: "file" });
            }}
            creatingParentId={createTargetParentId}
            creatingType={creatingType}
            creatingName={creatingName}
            onCreatingNameChange={setCreatingName}
            onSubmitCreate={submitCreate}
            onCancelCreate={cancelCreate}
            onStartCreate={startCreate}
            renamingId={renamingId}
            renamingName={renamingName}
            onStartRename={startRename}
            onRenamingNameChange={setRenamingName}
            onSubmitRename={submitRename}
            onCancelRename={cancelRename}
            onDeleteNode={requestDeleteNode}
            isReadOnly={Boolean(roomDbId && roomRole === "viewer")}
          />
        ))}
      </div>
      <AlertDialog open={pendingDeleteNode !== null} onOpenChange={(open) => !open && setPendingDeleteId(null)}>
        <AlertDialogContent onClick={(event) => event.stopPropagation()}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete {pendingDeleteNode?.type === "folder" ? "folder" : "file"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDeleteNode?.type === "folder"
                ? `This will remove "${pendingDeleteNode?.name}" and all nested files/folders from your editor workspace.`
                : `This will remove "${pendingDeleteNode?.name}" from your editor workspace.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                void confirmDeleteNode();
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}