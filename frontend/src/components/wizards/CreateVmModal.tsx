import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCluster } from '../../contexts/ClusterContext';
import { useTaskTracker } from '../../contexts/TaskTrackerContext';
import { pveGet, pveMutate } from '../../lib/api';
import { Button, Input, Modal, Select, Switch, useToast } from '../ui';

export function CreateVmModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { activeCluster, resources, refreshResources } = useCluster();
  const { trackTask } = useTaskTracker();
  const { toast } = useToast();
  const navigate = useNavigate();

  const nodes = resources.filter((r) => r.type === 'node' && r.node).map((r) => r.node!);
  const [step, setStep] = useState(0);
  const [submitting, setSubmitting] = useState(false);

  const [node, setNode] = useState('');
  const [vmid, setVmid] = useState('100');
  const [name, setName] = useState('');
  const [startOnBoot, setStartOnBoot] = useState(false);
  const [isoStorage, setIsoStorage] = useState('');
  const [isoFile, setIsoFile] = useState('');
  const [isos, setIsos] = useState<Array<{ volid: string }>>([]);
  const [osType, setOsType] = useState('l26');
  const [bios, setBios] = useState('seabios');
  const [machine, setMachine] = useState('q35');
  const [agent, setAgent] = useState(true);
  const [diskStorage, setDiskStorage] = useState('local-lvm');
  const [diskSize, setDiskSize] = useState('32');
  const [cores, setCores] = useState('2');
  const [sockets, setSockets] = useState('1');
  const [memory, setMemory] = useState('2048');
  const [bridge, setBridge] = useState('vmbr0');
  const [netModel, setNetModel] = useState('virtio');
  const [vlan, setVlan] = useState('');
  const [startAfterCreate, setStartAfterCreate] = useState(false);

  const userClearedIsoStorageRef = useRef(false);
  const activeClusterId = activeCluster?.id;
  const storages = resources.filter((r) => r.type === 'storage' && r.node === node);
  const isoStorages = storages.filter((s) => (s.content || '').includes('iso'));
  const diskStorages = storages.filter(
    (s) => (s.content || '').includes('images') || (s.content || '').includes('rootdir')
  );

  useEffect(() => {
    if (!open) return;
    setStep(0);
    setName('');
    setStartOnBoot(false);
    setIsoFile('');
    setOsType('l26');
    setBios('seabios');
    setMachine('q35');
    setAgent(true);
    setDiskSize('32');
    setCores('2');
    setSockets('1');
    setMemory('2048');
    setBridge('vmbr0');
    setNetModel('virtio');
    setVlan('');
    setStartAfterCreate(false);
    userClearedIsoStorageRef.current = false;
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
    const isoNames = isoStorages
      .map((s) => s.storage)
      .filter((s): s is string => Boolean(s));
    const diskNames = diskStorages
      .map((s) => s.storage)
      .filter((s): s is string => Boolean(s));

    if (isoNames.length > 0) {
      setIsoStorage((prev) => {
        if (prev && isoNames.includes(prev)) return prev;
        if (!prev && userClearedIsoStorageRef.current) return '';
        return isoNames[0];
      });
    } else if (resources.length > 0) {
      setIsoStorage('');
    }

    if (diskNames.length > 0) {
      setDiskStorage((prev) => (prev && diskNames.includes(prev) ? prev : diskNames[0]));
    }
  }, [open, node, activeClusterId, resources]);

  useEffect(() => {
    if (!open || !activeClusterId || !node || !isoStorage) {
      setIsos([]);
      setIsoFile('');
      return;
    }
    let cancelled = false;
    pveGet<Array<{ volid: string }>>(
      activeClusterId,
      `/nodes/${encodeURIComponent(node)}/storage/${encodeURIComponent(isoStorage)}/content`,
      { content: 'iso' }
    )
      .then((items) => {
        if (cancelled) return;
        const list = Array.isArray(items) ? items : [];
        setIsos(list);
        setIsoFile((prev) => (prev && list.some((iso) => iso.volid === prev) ? prev : ''));
      })
      .catch(() => {
        if (cancelled) return;
        setIsos([]);
        setIsoFile('');
      });
    return () => {
      cancelled = true;
    };
  }, [open, activeClusterId, node, isoStorage]);

  const handleCreate = async () => {
    if (!activeCluster || !node) return;
    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        vmid: Number(vmid),
        name: name.trim() || `vm-${vmid}`,
        ostype: osType,
        bios,
        machine,
        scsihw: 'virtio-scsi-single',
        scsi0: `${diskStorage}:${diskSize}`,
        sockets: Number(sockets),
        cores: Number(cores),
        memory: Number(memory),
        net0: `${netModel},bridge=${bridge}${vlan ? `,tag=${vlan}` : ''}`,
        agent: agent ? '1' : '0',
        onboot: startOnBoot ? 1 : 0,
        start: startAfterCreate ? 1 : 0,
      };
      if (isoFile) {
        payload.ide2 = `${isoFile},media=cdrom`;
      }
      if (bios === 'ovmf') {
        payload.efidisk0 = `${diskStorage}:1,efitype=4m,pre-enrolled-keys=1`;
      }

      const upid = await pveMutate(activeCluster.id, 'POST', `/nodes/${encodeURIComponent(node)}/qemu`, payload);
      trackTask(activeCluster.id, node, upid, `Create VM #${vmid}`);
      toast(`VM ${vmid} creation queued`, 'success');
      await refreshResources();
      onClose();
      navigate(`/nodes/${encodeURIComponent(node)}/qemu/${vmid}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to create VM', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const steps = ['General', 'OS & System', 'Disk & Compute', 'Network & Summary'];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Create Virtual Machine"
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
            <Select
              label="Target Node"
              value={node}
              onChange={(e) => {
                userClearedIsoStorageRef.current = false;
                setNode(e.target.value);
              }}
            >
              {nodes.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
            <Input
              label="VM ID"
              type="number"
              value={vmid}
              onChange={(e) => setVmid(e.target.value)}
            />
          </div>
          <Input
            label="VM Name"
            placeholder="e.g. ubuntu-app-01"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <div className="flex items-center gap-6 pt-2">
            <Switch checked={startOnBoot} onChange={setStartOnBoot} label="Start at boot" />
            <Switch
              checked={startAfterCreate}
              onChange={setStartAfterCreate}
              label="Start after created"
            />
          </div>
        </div>
      )}

      {step === 1 && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="ISO Storage"
              value={isoStorage}
              onChange={(e) => {
                const next = e.target.value;
                userClearedIsoStorageRef.current = next === '';
                setIsoStorage(next);
              }}
            >
              <option value="">None</option>
              {isoStorages.map((s) => (
                <option key={s.storage} value={s.storage}>
                  {s.storage}
                </option>
              ))}
            </Select>
            <Select label="ISO Image" value={isoFile} onChange={(e) => setIsoFile(e.target.value)}>
              <option value="">Do not use any media</option>
              {isos.map((iso) => (
                <option key={iso.volid} value={iso.volid}>
                  {iso.volid.split('/').pop()}
                </option>
              ))}
            </Select>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Select label="OS Type" value={osType} onChange={(e) => setOsType(e.target.value)}>
              <option value="l26">Linux 6.x - 2.6</option>
              <option value="win11">Windows 11 / 2022</option>
              <option value="win10">Windows 10 / 2019</option>
              <option value="other">Other</option>
            </Select>
            <Select label="BIOS" value={bios} onChange={(e) => setBios(e.target.value)}>
              <option value="seabios">SeaBIOS (Default)</option>
              <option value="ovmf">OVMF (UEFI)</option>
            </Select>
            <Select label="Machine" value={machine} onChange={(e) => setMachine(e.target.value)}>
              <option value="q35">q35</option>
              <option value="i440fx">i440fx</option>
            </Select>
          </div>
          <Switch checked={agent} onChange={setAgent} label="Enable QEMU Guest Agent" />
        </div>
      )}

      {step === 2 && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Disk Storage"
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
          <div className="grid grid-cols-3 gap-3">
            <Input
              label="Sockets"
              type="number"
              value={sockets}
              onChange={(e) => setSockets(e.target.value)}
            />
            <Input
              label="Cores"
              type="number"
              value={cores}
              onChange={(e) => setCores(e.target.value)}
            />
            <Input
              label="Memory (MiB)"
              type="number"
              value={memory}
              onChange={(e) => setMemory(e.target.value)}
            />
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-3">
            <Input label="Bridge" value={bridge} onChange={(e) => setBridge(e.target.value)} />
            <Select label="Model" value={netModel} onChange={(e) => setNetModel(e.target.value)}>
              <option value="virtio">VirtIO (paravirtualized)</option>
              <option value="e1000">Intel E1000</option>
              <option value="rtl8139">Realtek RTL8139</option>
            </Select>
            <Input
              label="VLAN Tag (optional)"
              placeholder="None"
              value={vlan}
              onChange={(e) => setVlan(e.target.value)}
            />
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3 text-xs space-y-1">
            <div className="font-semibold text-[var(--text-primary)] mb-1">Summary</div>
            <div className="text-[var(--text-secondary)]">
              Node: <span className="text-[var(--text-primary)]">{node}</span> · VMID:{' '}
              <span className="text-[var(--text-primary)]">{vmid}</span> · Name:{' '}
              <span className="text-[var(--text-primary)]">{name || `vm-${vmid}`}</span>
            </div>
            <div className="text-[var(--text-secondary)]">
              Compute: {sockets}x{cores} vCPU · {memory} MiB RAM · {diskStorage}:{diskSize}G
            </div>
          </div>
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
            Create VM
          </Button>
        )}
      </div>
    </Modal>
  );
}
