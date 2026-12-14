import { useEffect, useState } from 'react';
import { useAuth } from '../../AuthContext';
import { fetchCourses } from '../../services/courses';
import { workflowRequest } from '../../services/workflow';

type Status = { material_id: string; queued: number; ready: number; failed: number; applied: number; outdated?: number };
export function usePreparationStatuses(course: string, enabled: boolean, refresh: string) {
  const { user } = useAuth();
  const owner = user?.id || '';
  const [state, setState] = useState<{ owner: string; course: string; rows: Status[]; error: string }>({ owner: '', course: '', rows: [], error: '' });
  useEffect(() => {
    if (!owner || !course || !enabled) return;
    const controller = new AbortController();
    let loading = false;
    async function load() {
      if (loading || controller.signal.aborted) return;
      loading = true;
      try {
        const id = (await fetchCourses()).find(c => c.name === course)?.id;
        if (controller.signal.aborted) return;
        if (!id) throw new Error('과목을 찾을 수 없어요.');
        const result = await workflowRequest<{ materials: Status[] }>(`/preparation-requests/statuses?${new URLSearchParams({ course_id: id })}`, 'GET', undefined, controller.signal);
        if (!controller.signal.aborted) setState({ owner, course, rows: result.materials, error: '' });
      } catch {
        if (!controller.signal.aborted) setState(previous => ({ owner, course,
          rows: previous.owner === owner && previous.course === course ? previous.rows : [],
          error: '자동 준비 상태를 불러오지 못했어요. 자료 상세에서 다시 확인할 수 있어요.' }));
      } finally { loading = false; }
    }
    const run = () => { void load(); };
    run();
    const timer = setInterval(run, 10000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [owner, course, enabled, refresh]);
  const current = enabled && state.owner === owner && state.course === course;
  return { statuses: new Map((current ? state.rows : []).map(row => [row.material_id, row])), error: current ? state.error : '' };
}

export function preparationStatusLabel(status?: Status) {
  if (!status) return '';
  return [status.queued && `준비 중 ${status.queued}`, status.ready && `초안 ${status.ready}`,
    status.failed && `준비 실패 ${status.failed}`, status.applied && `저장 ${status.applied}`,
    status.outdated && `이전 원문 결과 ${status.outdated}`].filter(Boolean).join(' · ');
}
