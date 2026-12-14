"""Stable job presentation contract for host task centres."""
from datetime import timezone


def _as_utc(value):
    if value is None:
        return None
    return value.astimezone(timezone.utc) if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def job_snapshot_payload(snapshot):
    def timestamp(value):
        utc_value = _as_utc(value)
        return utc_value.timestamp() if utc_value is not None else None
    created_at = _as_utc(snapshot.created_at)
    return {'job_id':snapshot.id,'workspace_id':snapshot.workspace_id,'actor_id':snapshot.actor_id,
            'parent_job_id':snapshot.parent_job_id,'resource':{'type':snapshot.resource_type,'id':snapshot.resource_id},
            'operation':snapshot.operation,'status':snapshot.status,'attempt_count':snapshot.attempt_count,
            'max_attempts':snapshot.max_attempts,'cancel_requested':snapshot.cancel_requested,
            'failure_code':snapshot.failure_code,'failure_detail':snapshot.failure_detail,
            'result_content_version':snapshot.result_content_version,
            'created_at':created_at.isoformat() if created_at is not None else None,
            'started_at':timestamp(snapshot.started_at),'finished_at':timestamp(snapshot.finished_at),
            'accounting_status':snapshot.accounting_status}
