import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Download, HardDrive, Trash2, Upload } from 'lucide-react';
import { useCluster } from '../contexts/ClusterContext';
import { useAuth } from '../contexts/AuthContext';
import { pveGet, pveMutate } from '../lib/api';
import { formatBytes } from '../lib/format';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  GaugeRing,
  Input,
  Modal,
  Select,
  Tabs,
  useToast,
} from '../components/ui';

interface StorageContentItem {
  volid: string;
  content: string;
  format?: string;
  size?: number;
  vmid?: number;
}

export function StoragePage() {
  const { node = '', storage = '' } = useParams();
  const { activeCluster, resources } = useCluster();
  const { user } = useAuth();
  const { toast } = useToast();

  const [tab, setTab] = useState('all');
  const [items, setItems] = useState<StorageContentItem[]>([]);
  const [templates, setTemplates] = useState<Array<Record<string, unknown>>>([]);
  const [loading, setLoading] = useState(true);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadContent, setUploadContent] = useState<'iso' | 'vztmpl'>('iso');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);

  const [urlOpen, setUrlOpen] = useState(false);
  const [dlUrl, setDlUrl] = useState('');
  const [dlFilename, setDlFilename] = useState('');
  const [dlContent, setDlContent] = useState<'iso' | 'vztmpl'>('iso');
  const [tplOpen, setTplOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);

  const storageRes = resources.find(
    (r) => r.type === 'storage' && r.node === node && r.storage === storage
  );

  const loadContent = useCallback(async () => {
    if (!activeCluster || !node || !storage) return;
    setLoading(true);
    try {
      const res = await pveGet<StorageContentItem[]>(
        activeCluster.id,
        `/nodes/${encodeURIComponent(node)}/storage/${encodeURIComponent(storage)}/content`
      );
      setItems(Array.isArray(res) ? res : []);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to load storage content', 'error');
    } finally {
      setLoading(false);
    }
  }, [activeCluster, node, storage, toast]);

  useEffect(() => {
    void loadContent();
  }, [loadContent]);

  useEffect(() => {
    return () => {
      xhrRef.current?.abort();
    };
  }, []);

  const closeUploadModal = () => {
    if (xhrRef.current) {
      xhrRef.current.abort();
      xhrRef.current = null;
    }
    setUploading(false);
    setUploadProgress(null);
    setUploadOpen(false);
  };

  const loadTemplatesCatalog = async () => {
    if (!activeCluster) return;
    setTplOpen(true);
    try {
      const res = await pveGet<Array<Record<string, unknown>>>(
        activeCluster.id,
        `/nodes/${encodeURIComponent(node)}/aplinfo`
      );
      setTemplates(Array.isArray(res) ? res.slice(0, 60) : []);
    } catch {
      setTemplates([]);
    }
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCluster || !uploadFile) return;
    setUploading(true);
    setUploadProgress(0);
    try {
      const form = new FormData();
      form.append('content', uploadContent);
      form.append('filename', uploadFile);
      const url = `/api/pve/${encodeURIComponent(activeCluster.id)}/upload/${encodeURIComponent(
        node
      )}/${encodeURIComponent(storage)}`;

      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhrRef.current = xhr;
        xhr.open('POST', url, true);
        xhr.withCredentials = true;

        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && ev.total > 0) {
            const pct = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
            setUploadProgress(pct);
          }
        };

        xhr.onload = () => {
          xhrRef.current = null;
          if (xhr.status >= 200 && xhr.status < 300) {
            setUploadProgress(100);
            resolve();
          } else {
            let errMsg = `Upload failed (${xhr.status})`;
            try {
              const errBody = JSON.parse(xhr.responseText) as { error?: string; message?: string };
              if (errBody?.error) errMsg = errBody.error;
              else if (errBody?.message) errMsg = errBody.message;
            } catch {
              // ignore non-JSON body
            }
            reject(new Error(errMsg));
          }
        };

        xhr.onerror = () => {
          xhrRef.current = null;
          reject(new Error('Network error during upload'));
        };

        xhr.onabort = () => {
          xhrRef.current = null;
          reject(new Error('Upload cancelled'));
        };

        xhr.send(form);
      });

      toast('File uploaded to Proxmox storage', 'success');
      setUploadOpen(false);
      setUploadFile(null);
      setUploadProgress(null);
      await loadContent();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Upload failed';
      if (msg === 'Upload cancelled') {
        toast('Upload cancelled', 'info');
      } else {
        toast(msg, 'error');
      }
    } finally {
      setUploading(false);
      setUploadProgress(null);
    }
  };

  const handleDownloadUrl = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCluster) return;
    const trimmedUrl = dlUrl.trim();
    const trimmedFilename = dlFilename.trim();
    if (!trimmedUrl || !trimmedFilename) {
      toast('Both URL and Filename are required', 'error');
      return;
    }
    void pveMutate(
      activeCluster.id,
      'POST',
      `/nodes/${encodeURIComponent(node)}/storage/${encodeURIComponent(storage)}/download-url`,
      { url: trimmedUrl, filename: trimmedFilename, content: dlContent }
    )
      .then(() => {
        toast('Download queued in Proxmox', 'success');
        setUrlOpen(false);
        setDlUrl('');
        setDlFilename('');
      })
      .catch((err) => toast(err.message, 'error'));
  };

  const filtered = items.filter((item) => tab === 'all' || item.content === tab);
  const usedPct =
    storageRes?.maxdisk && storageRes.maxdisk > 0
      ? ((storageRes.disk ?? 0) / storageRes.maxdisk) * 100
      : 0;
  const isAdmin = user?.role === 'admin';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-2.5 text-purple-400">
            <HardDrive className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-[var(--text-primary)]">
              Storage: {storage}
            </h1>
            <p className="text-xs text-[var(--text-secondary)]">
              Node {node} · {storageRes?.plugintype || 'storage'} · Content: {storageRes?.content || 'all'}
            </p>
          </div>
        </div>

        {isAdmin && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => setUploadOpen(true)}>
              <Upload className="h-3.5 w-3.5" /> Upload
            </Button>
            <Button size="sm" onClick={() => setUrlOpen(true)}>
              <Download className="h-3.5 w-3.5" /> Download from URL
            </Button>
            <Button size="sm" variant="primary" onClick={() => void loadTemplatesCatalog()}>
              CT Templates
            </Button>
          </div>
        )}
      </div>

      <Card className="inline-block">
        <GaugeRing
          value={usedPct}
          label="Storage Utilization"
          sublabel={`${formatBytes(storageRes?.disk)} / ${formatBytes(storageRes?.maxdisk)}`}
        />
      </Card>

      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'all', label: 'All Volumes', badge: items.length },
          { id: 'iso', label: 'ISOs' },
          { id: 'vztmpl', label: 'CT Templates' },
          { id: 'backup', label: 'Backups' },
          { id: 'images', label: 'VM Disks' },
          { id: 'rootdir', label: 'CT Volumes' },
        ]}
      />

      <Card padding="p-0" className="overflow-hidden">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
            <tr>
              <th className="px-4 py-3 font-medium">Volume ID</th>
              <th className="px-4 py-3 font-medium">Type</th>
              <th className="px-4 py-3 font-medium">Format</th>
              <th className="px-4 py-3 font-medium">Size</th>
              <th className="px-4 py-3 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-subtle)]">
            {filtered.map((item) => (
              <tr key={item.volid} className="hover:bg-[var(--bg-hover)]/40">
                <td className="px-4 py-3 font-mono-code text-[var(--text-primary)]">{item.volid}</td>
                <td className="px-4 py-3">
                  <Badge>{item.content}</Badge>
                </td>
                <td className="px-4 py-3 text-[var(--text-secondary)]">{item.format || '—'}</td>
                <td className="px-4 py-3 text-[var(--text-secondary)]">{formatBytes(item.size)}</td>
                <td className="px-4 py-3 text-right">
                  {isAdmin && (
                    <Button size="sm" variant="danger" onClick={() => setDeleteTarget(item.volid)}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </td>
              </tr>
            ))}
            {!loading && filtered.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-[var(--text-muted)]">
                  No volumes found in this category
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>

      <Modal open={uploadOpen} onClose={closeUploadModal} title="Upload to Storage">
        <form onSubmit={handleUpload} className="space-y-3">
          <Select
            label="Content Type"
            value={uploadContent}
            onChange={(e) => setUploadContent(e.target.value as 'iso' | 'vztmpl')}
            disabled={uploading}
          >
            <option value="iso">ISO Image</option>
            <option value="vztmpl">LXC Container Template</option>
          </Select>
          <input
            type="file"
            onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
            className="block w-full text-xs text-[var(--text-secondary)]"
            disabled={uploading}
            required
          />
          {uploading && uploadProgress !== null && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                <span>
                  {uploadProgress < 100 ? 'Uploading to Proxmox...' : 'Finalizing on Proxmox...'}
                </span>
                <span className="font-mono-code font-medium text-[var(--text-primary)]">
                  {uploadProgress}%
                </span>
              </div>
              <div
                className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]"
                role="progressbar"
                aria-valuenow={uploadProgress}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-all duration-150"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            </div>
          )}
          <div className="pt-2 flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={closeUploadModal}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" loading={uploading} disabled={!uploadFile}>
              Upload
            </Button>
          </div>
        </form>
      </Modal>

      <Modal open={urlOpen} onClose={() => setUrlOpen(false)} title="Download from URL">
        <form onSubmit={handleDownloadUrl} className="space-y-3">
          <Select
            label="Content Type"
            value={dlContent}
            onChange={(e) => setDlContent(e.target.value as 'iso' | 'vztmpl')}
          >
            <option value="iso">ISO Image</option>
            <option value="vztmpl">LXC Template</option>
          </Select>
          <Input label="URL" value={dlUrl} onChange={(e) => setDlUrl(e.target.value)} required />
          <Input
            label="Filename"
            placeholder="ubuntu-24.04-live-server-amd64.iso"
            value={dlFilename}
            onChange={(e) => setDlFilename(e.target.value)}
            required
          />
          <div className="pt-2 flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setUrlOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              type="submit"
              disabled={!dlUrl.trim() || !dlFilename.trim()}
            >
              Download
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={tplOpen}
        onClose={() => setTplOpen(false)}
        title="Official Proxmox LXC Templates"
        maxWidth="max-w-2xl"
      >
        <div className="divide-y divide-[var(--border-subtle)] max-h-[60vh] overflow-y-auto">
          {templates.map((t) => (
            <div key={String(t.template)} className="py-2.5 flex items-center justify-between gap-3 text-xs">
              <div>
                <div className="font-semibold text-[var(--text-primary)]">{String(t.template)}</div>
                <div className="text-[var(--text-muted)]">{String(t.headline || t.os || '')}</div>
              </div>
              <Button
                size="sm"
                onClick={() =>
                  activeCluster &&
                  void pveMutate(
                    activeCluster.id,
                    'POST',
                    `/nodes/${encodeURIComponent(node)}/aplinfo`,
                    { storage, template: t.template }
                  )
                    .then(() => {
                      toast(`Downloading ${t.template}`, 'success');
                      setTplOpen(false);
                    })
                    .catch((err) => toast(err.message, 'error'))
                }
              >
                <Download className="h-3.5 w-3.5" /> Download
              </Button>
            </div>
          ))}
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (!activeCluster || !deleteTarget) return;
          void pveMutate(
            activeCluster.id,
            'DELETE',
            `/nodes/${encodeURIComponent(node)}/storage/${encodeURIComponent(
              storage
            )}/content/${encodeURIComponent(deleteTarget)}`
          )
            .then(() => {
              toast('Volume deleted', 'success');
              setDeleteTarget(null);
              void loadContent();
            })
            .catch((err) => toast(err.message, 'error'));
        }}
        title="Delete Volume"
        message={`Permanently delete '${deleteTarget}'?`}
        confirmLabel="Delete"
      />
    </div>
  );
}
