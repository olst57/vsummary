from datetime import datetime, timezone
from types import SimpleNamespace as Item
from backend.api.adapters.job_status import durable_status


def test_batch_averages_child_progress_and_restores_current_child_history():
    now = datetime.now(timezone.utc)
    parent = Item(id='parent', status='waiting_children', cancel_requested=False, failure_detail=None, started_at=now)
    children = [Item(id='done', status='succeeded'), Item(id='active', status='running'), Item(id='queued', status='queued')]
    def event(stage, progress):
        return Item(status='running', stage=stage, progress=progress, detail=stage, occurred_at=now)
    histories = {'parent': [event('waiting_children', 0)], 'done': [event('publish', 99)],
        'active': [event('transcribe', 50), event('generate_ai_summary', None)], 'queued': []}
    class Repository:
        def latest_for_resource(self, **kwargs): return parent
        def children(self, *args, **kwargs): return children
        def events(self, job_id, **kwargs): return histories[job_id]
    snapshot = durable_status(Repository(), workspace_id='workspace', resource_id='series', operations=('generate_series_batch',), batch=True)
    assert snapshot['progress'] == 50
    assert snapshot['stage'] == 'generate_ai_summary'
    assert snapshot['finished'] == 1
    assert [event['stage'] for event in snapshot['events']] == ['transcribe', 'generate_ai_summary']


def test_single_job_progress_uses_latest_stage_value_instead_of_stale_100_max():
    now = datetime.now(timezone.utc)
    job = Item(id='job-1', status='running', cancel_requested=False, failure_detail=None, started_at=now)
    events = [
        Item(sequence=1, status='running', stage='download', progress=100.0, detail='下载完成', occurred_at=now),
        Item(sequence=2, status='running', stage='transcribe', progress=61.6, detail='语音转写中', occurred_at=now),
        Item(sequence=3, status='running', stage='transcribe', progress=None, detail='整理字幕', occurred_at=now),
    ]

    class Repository:
        def latest_for_resource(self, **kwargs): return job
        def events(self, *args, **kwargs): return events

    snapshot = durable_status(Repository(), workspace_id='ws', resource_id='vid', operations=('generate_summary',))
    assert snapshot['progress'] == 61.6
    assert snapshot['stage'] == 'transcribe'
    assert snapshot['notices'] == []


def test_durable_status_exposes_reasoning_stepdown_notices_without_disturbing_progress():
    now = datetime.now(timezone.utc)
    job = Item(id='job-2', status='succeeded', cancel_requested=False, failure_detail=None, started_at=now)
    notice = '输出超出长度上限被截断，已临时将思考强度从「高」降至「中」重试（不影响全局设置）'
    events = [
        Item(sequence=1, status='running', stage='generate_ai_summary', progress=70.0, detail='生成概括', occurred_at=now),
        Item(sequence=2, status='running', stage='reasoning_stepdown', progress=None, detail=notice, occurred_at=now),
        Item(sequence=3, status='succeeded', stage='complete', progress=100.0, detail='任务已完成', occurred_at=now),
    ]

    class Repository:
        def latest_for_resource(self, **kwargs): return job
        def events(self, *args, **kwargs): return events

    snapshot = durable_status(Repository(), workspace_id='ws', resource_id='vid', operations=('generate_video_ai_summary',))
    assert snapshot['status'] == 'succeeded'
    assert snapshot['progress'] == 100
    assert snapshot['notices'] == [notice]
