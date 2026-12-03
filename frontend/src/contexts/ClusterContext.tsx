import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch, pveGet } from '../lib/api';
import type { Cluster, PveResource, PveTask } from '../types';
import { useAuth } from './AuthContext';

interface ClusterContextValue {
  clusters: Cluster[];
  activeCluster: Cluster | null;
  setActiveClusterId: (id: string) => void;
  resources: PveResource[];
  tasks: PveTask[];
  loadingClusters: boolean;
  loadingResources: boolean;
  resourceError: string | null;
  refreshClusters: () => Promise<void>;
  refreshResources: () => Promise<void>;
}

const ClusterContext = createContext<ClusterContextValue | null>(null);

export function ClusterProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [clusters, setClusters] = useState<Cluster[]>([]);
  const [activeClusterId, setActiveClusterId] = useState<string>(
    () => localStorage.getItem('vex-active-cluster') || ''
  );
  const [resources, setResources] = useState<PveResource[]>([]);
  const [tasks, setTasks] = useState<PveTask[]>([]);
  const [loadingClusters, setLoadingClusters] = useState(false);
  const [loadingResources, setLoadingResources] = useState(false);
  const [resourceError, setResourceError] = useState<string | null>(null);

  const refreshClusters = useCallback(async () => {
    if (!user || user.mustChangePassword) {
      setClusters([]);
      setResources([]);
      setTasks([]);
      setResourceError(null);
      return;
    }
    setLoadingClusters(true);
    try {
      const res = await apiFetch<{ clusters: Cluster[] }>('/api/clusters');
      setClusters(res.clusters);
      if (res.clusters.length > 0) {
        setActiveClusterId((prev) => {
          if (prev && res.clusters.some((c) => c.id === prev)) return prev;
          const def = res.clusters.find((c) => c.isDefault) ?? res.clusters[0];
          localStorage.setItem('vex-active-cluster', def.id);
          return def.id;
        });
      }
    } catch {
      setClusters([]);
    } finally {
      setLoadingClusters(false);
    }
  }, [user]);

  const activeCluster = clusters.find((c) => c.id === activeClusterId) ?? clusters[0] ?? null;

  const refreshResources = useCallback(async () => {
    if (!user || user.mustChangePassword || !activeCluster) {
      setResources([]);
      setTasks([]);
      setResourceError(null);
      return;
    }
    setLoadingResources(true);
    try {
      const [resList, taskList] = await Promise.all([
        pveGet<PveResource[]>(activeCluster.id, '/cluster/resources'),
        pveGet<PveTask[]>(activeCluster.id, '/cluster/tasks').catch(() => []),
      ]);
      setResources(Array.isArray(resList) ? resList : []);
      setTasks(Array.isArray(taskList) ? taskList.slice(0, 40) : []);
      setResourceError(null);
    } catch (err) {
      setResourceError(err instanceof Error ? err.message : 'Failed to load cluster resources');
    } finally {
      setLoadingResources(false);
    }
  }, [user, activeCluster]);

  useEffect(() => {
    void refreshClusters();
  }, [refreshClusters]);

  useEffect(() => {
    if (!user || user.mustChangePassword || !activeCluster) {
      setResources([]);
      setTasks([]);
      setResourceError(null);
      return;
    }
    localStorage.setItem('vex-active-cluster', activeCluster.id);
    if (!document.hidden) {
      void refreshResources();
    }
    const timer = setInterval(() => {
      if (!document.hidden) {
        void refreshResources();
      }
    }, 6000);
    const handleVisibilityChange = () => {
      if (!document.hidden) {
        void refreshResources();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [user, activeCluster, refreshResources]);

  return (
    <ClusterContext.Provider
      value={{
        clusters,
        activeCluster,
        setActiveClusterId: (id: string) => {
          localStorage.setItem('vex-active-cluster', id);
          setActiveClusterId(id);
        },
        resources,
        tasks,
        loadingClusters,
        loadingResources,
        resourceError,
        refreshClusters,
        refreshResources,
      }}
    >
      {children}
    </ClusterContext.Provider>
  );
}

export function useCluster() {
  const ctx = useContext(ClusterContext);
  if (!ctx) throw new Error('useCluster must be used within ClusterProvider');
  return ctx;
}
