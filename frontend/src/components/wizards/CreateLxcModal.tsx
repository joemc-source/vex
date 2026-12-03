import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCluster } from '../../contexts/ClusterContext';
import { useTaskTracker } from '../../contexts/TaskTrackerContext';
import { pveGet, pveMutate } from '../../lib/api';
import { Button, Input, Modal, Select, Switch, useToast } from '../ui';

export function CreateLxcModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { activeCluster, resources, refreshResources } = useCluster();
  const { trackTask } = useTaskTracker();
  const { toast } = useToast();
  const navigate = useNavigate();

  const nodes = resources.filter((r) => r.type === 'node' && r.node).map((r) => r.node!);
  const [step, setStep] = useState(0);
  const [submitting, setSubmitting] = useState(false);

  const [node, setNode] = useState('');
  const [vmid, setVmid] = useState('100');
  const [hostname, setHostname] = useState('');
  const [password, setPassword] = useState('');
  const [unprivileged, setUnprivileged] = useState(true);
  const [nesting, setNesting] = useState(true);
  const [tplStorage, setTplStorage] = useState('');
  const [tplFile, setTplFile] = useState('');
  const [templates, setTemplates] = useState<Array<{ volid: string }>>([]);
  const [diskStorage, setDiskStorage] = useState('local-lvm');
  const [diskSize, setDiskSize] = useState('8');
  const [cores, setCores] = useState('2');
  const [memory, setMemory] = useState('1024');
  const [swap, setSwap] = useState('512');
  const [bridge, setBridge] = useState('vmbr0');
  const [ipMode, setIpMode] = useState<'dhcp' | 'static'>('dhcp');
  const [ipCidr, setIpCidr] = useState('');
  const [gateway, setGateway] = useState('');
  const [startAfterCreate, setStartAfterCreate] = useState(true);

  const activeClusterId = activeCluster?.id;
  const storages = resources.filter((r) => r.type === 'storage' && r.node === node);
  const tplStorages = storages.filter((s) => (s.content || '').includes('vztmpl'));
  const diskStorages = storages.filter((s) => (s.content || '').includes('rootdir'));

  useEffect(() => {
    if (!open) return;
    setStep(0);
    setHostname('');
    setPassword('');
    setUnprivileged(true);
    setNesting(true);
    setTplFile('');
    setDiskSize('8');
    setCores('2');
    setMemory('1024');
    setSwap('512');
    setBridge('vmbr0');
    setIpMode('dhcp');
    setIpCidr('');
    setGateway('');
    setStartAfterCreate(true);
  }, [open]);

  useEffect(() => {
    if (!open || !activeClusterId) return;
    let cancelled = false;
    pveGet<number>(activeClusterId, '/cluster/nextid')
      .then((id) => {
        if (!cancelled) setVmid(String(id));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, activeClusterId]);

  useEffect(() => {
    if (nodes.length === 0) return;
    setNode((prev) => (prev && nodes.includes(prev) ? prev : nodes[0]));
  }, [open, resources]);

  useEffect(() => {
    if (!node || !activeClusterId) return;
    const tplNames = tplStorages
      .map((s) => s.storage)
      .filter((s): s is string => Boolean(s));
    const diskNames = diskStorages
      .map((s) => s.storage)
      .filter((s): s is string => Boolean(s));

    if (tplNames.length > 0) {
      setTplStorage((prev) => (prev && tplNames.includes(prev) ? prev : tplNames[0]));
    } else if (resources.length > 0) {
      setTplStorage('');
    }

    if (diskNames.length > 0) {
      setDiskStorage((prev) => (prev && diskNames.includes(prev) ? prev : diskNames[0]));
    }
  }, [open, node, activeClusterId, resources]);

  useEffect(() => {
    if (!open || !activeClusterId || !node || !tplStorage) {
      setTemplates([]);
      setTplFile('');
      return;
    }
    let cancelled = false;
    pveGet<Array<{ volid: string }>>(
      activeClusterId,
      `/nodes/${encodeURIComponent(node)}/storage/${encodeURIComponent(tplStorage)}/content`,
      { content: 'vztmpl' }
    )
      .then((items) => {
        if (cancelled) return;
        const list = Array.isArray(items) ? items : [];
        setTemplates(list);
        setTplFile((prev) =>
          prev && list.some((t) => t.volid === prev) ? prev : (list[0]?.volid ?? '')
        );
      })
      .catch(() => {
        if (cancelled) return;
        setTemplates([]);
        setTplFile('');
      });
    return () => {
      cancelled = true;
    };
  }, [open, activeClusterId, node, tplStorage]);

  const handleCreate = async () => {
    if (!activeCluster || !node || !tplFile) {
      toast('Please select an OS template', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const net0 =
        ipMode === 'dhcp'
          ? `name=eth0,bridge=${bridge},ip=dhcp`
          : `name=eth0,bridge=${bridge},ip=${ipCidr}${gateway ? `,gw=${gateway}` : ''}`;

      const payload: Record<string, unknown> = {
        vmid: Number(vmid),
        hostname: hostname.trim() || `ct-${vmid}`,
        ostemplate: tplFile,
        password: password || undefined,
        unprivileged: unprivileged ? 1 : 0,
        features: nesting ? 'nesting=1' : undefined,
        rootfs: `${diskStorage}:${diskSize}`,
        cores: Number(cores),
        memory: Number(memory),
        swap: Number(swap),
        net0,
        start: startAfterCreate ? 1 : 0,
      };

      const upid = await pveMutate(activeCluster.id, 'POST', `/nodes/${encodeURIComponent(node)}/lxc`, payload);
      trackTask(activeCluster.id, node, upid, `Create LXC #${vmid}`);
      toast(`LXC ${vmid} creation queued`, 'success');
      await refreshResources();
      onClose();
      navigate(`/nodes/${encodeURIComponent(node)}/lxc/${vmid}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to create LXC', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const steps = ['General', 'Template & Disk', 'Compute & Network'];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Create LXC Container"
      subtitle={`Step ${step + 1} of ${steps.length}: ${steps[step]}`}
      maxWidth="max-w-xl"
    >
      <div className="mb-4 flex gap-1.5">
        {steps.map((s, idx) => (
          <div
            key={s}
            className={`h-1.5 flex-1 rounded-full ${
              idx <= step ? 'bg-[var(--accent)]' : 'bg-[var(--bg-elevated)]'
            }`}
          />
        ))}
      </div>

      {step === 0 && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Select label="Target Node" value={node} onChange={(e) => setNode(e.target.value)}>
              {nodes.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
            <Input label="CT ID" type="number" value={vmid} onChange={(e) => setVmid(e.target.value)} />
          </div>
          <Input
            label="Hostname"
            placeholder="e.g. web-proxy"
            value={hostname}
            onChange={(e) => setHostname(e.target.value)}
          />
          <Input
            label="Root Password"
            type="password"
            placeholder="Minimum 5 characters"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <div className="flex flex-wrap items-center gap-5 pt-2">
            <Switch checked={unprivileged} onChange={setUnprivileged} label="Unprivileged container" />
            <Switch checked={nesting} onChange={setNesting} label="Nesting" />
            <Switch checked={startAfterCreate} onChange={setStartAfterCreate} label="Start after created" />
          </div>
        </div>
      )}

      {step === 1 && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Template Storage"
              value={tplStorage}
              onChange={(e) => setTplStorage(e.target.value)}
            >
              {tplStorages.map((s) => (
                <option key={s.storage} value={s.storage}>
                  {s.storage}
                </option>
              ))}
            </Select>
            <Select
              label="OS Template"
              value={tplFile}
              onChange={(e) => setTplFile(e.target.value)}
            >
              {templates.length === 0 && <option value="">No templates available</option>}
              {templates.map((t) => (
                <option key={t.volid} value={t.volid}>
                  {t.volid.split('/').pop()}
                </option>
              ))}
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="RootFS Storage"
              value={diskStorage}
              onChange={(e) => setDiskStorage(e.target.value)}
            >
              {diskStorages.map((s) => (
                <option key={s.storage} value={s.storage}>
                  {s.storage}
                </option>
              ))}
            </Select>
            <Input
              label="Disk Size (GiB)"
              type="number"
              value={diskSize}
              onChange={(e) => setDiskSize(e.target.value)}
            />
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-3">
            <Input label="Cores" type="number" value={cores} onChange={(e) => setCores(e.target.value)} />
            <Input
              label="Memory (MiB)"
              type="number"
              value={memory}
              onChange={(e) => setMemory(e.target.value)}
            />
            <Input label="Swap (MiB)" type="number" value={swap} onChange={(e) => setSwap(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Input label="Bridge" value={bridge} onChange={(e) => setBridge(e.target.value)} />
            <Select
              label="IPv4 Mode"
              value={ipMode}
              onChange={(e) => setIpMode(e.target.value as 'dhcp' | 'static')}
            >
              <option value="dhcp">DHCP</option>
              <option value="static">Static IP</option>
            </Select>
          </div>
          {ipMode === 'static' && (
            <div className="grid grid-cols-2 gap-3">
              <Input
                label="IPv4/CIDR"
                placeholder="192.0.2.50/24"
                value={ipCidr}
                onChange={(e) => setIpCidr(e.target.value)}
              />
              <Input
                label="Gateway"
                placeholder="192.0.2.1"
                value={gateway}
                onChange={(e) => setGateway(e.target.value)}
              />
            </div>
          )}
        </div>
      )}

      <div className="mt-5 flex items-center justify-between">
        <Button variant="secondary" onClick={step === 0 ? onClose : () => setStep((s) => s - 1)}>
          {step === 0 ? 'Cancel' : 'Back'}
        </Button>
        {step < steps.length - 1 ? (
          <Button variant="primary" onClick={() => setStep((s) => s + 1)}>
            Next
          </Button>
        ) : (
          <Button variant="primary" loading={submitting} onClick={() => void handleCreate()}>
            Create Container
          </Button>
        )}
      </div>
    </Modal>
  );
}
