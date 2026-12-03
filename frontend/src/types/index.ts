export type UserRole = 'admin' | 'operator' | 'viewer';

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  email: string;
  role: UserRole;
  mustChangePassword: boolean;
  totpEnabled?: boolean;
  oidcLinked?: boolean;
}

export interface VexUser extends AuthUser {
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}

export interface ClusterSshHostKey {
  host: string;
  port: number;
  fingerprint: string;
  keyType: string;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface Cluster {
  id: string;
  name: string;
  host?: string;
  port?: number;
  tokenId?: string;
  opTokenId?: string | null;
  hasOpToken?: boolean;
  roTokenId?: string | null;
  hasRoToken?: boolean;
  pamUsername?: string | null;
  hasPamAuth?: boolean;
  sshUsername?: string | null;
  sshPort?: number;
  hasSshKey?: boolean;
  sshHostKeys?: ClusterSshHostKey[];
  verifySsl: boolean;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface OidcSettings {
  enabled: boolean;
  providerName: string;
  issuerUrl: string;
  clientId: string;
  hasClientSecret: boolean;
  redirectUri: string;
  scopes: string;
  autoProvision: boolean;
  defaultRole: UserRole;
  adminGroup: string;
  groupsClaim: string;
}

export interface AuditLog {
  id: number;
  user_id: string | null;
  username: string | null;
  action: string;
  target: string;
  method: string;
  status: number;
  details: string | null;
  ip: string | null;
  created_at: string;
}

export interface PveResource {
  id: string;
  type: 'node' | 'qemu' | 'lxc' | 'storage' | 'pool' | 'sdn';
  node?: string;
  vmid?: number;
  name?: string;
  status?: string;
  cpu?: number;
  maxcpu?: number;
  mem?: number;
  maxmem?: number;
  disk?: number;
  maxdisk?: number;
  netin?: number;
  netout?: number;
  diskread?: number;
  diskwrite?: number;
  uptime?: number;
  template?: number;
  tags?: string;
  storage?: string;
  plugintype?: string;
  content?: string;
  shared?: number;
  hastate?: string;
}

export interface PveTask {
  upid: string;
  node: string;
  pid: number;
  pstart: number;
  starttime: number;
  endtime?: number;
  type: string;
  id?: string;
  user: string;
  status?: string;
}

export interface PveSnapshot {
  name: string;
  description?: string;
  snaptime?: number;
  vmstate?: number;
  parent?: string;
}

export interface TemperatureSensor {
  id: string;
  label: string;
  chip: string;
  category: 'cpu' | 'board' | 'disk' | 'other';
  tempC: number;
  highC?: number | null;
  critC?: number | null;
  source: 'api' | 'ssh' | 'smart';
}

export interface NodeTemperatureSnapshot {
  node: string;
  cpuTemp: number | null;
  boardTemp: number | null;
  diskTemp: number | null;
  maxTemp: number | null;
  sensors: TemperatureSensor[];
  sources: Array<'api' | 'ssh' | 'smart'>;
  sshConfigured: boolean;
  sshAuthMode: 'key' | 'none';
  sshError?: string;
  updatedAt: number;
}

export interface TemperatureHistoryPoint {
  time: number;
  cpuTemp: number | null;
  boardTemp: number | null;
  diskTemp: number | null;
  maxTemp: number | null;
}

export interface NodeTemperatureResponse {
  current: NodeTemperatureSnapshot;
  history: TemperatureHistoryPoint[];
}
