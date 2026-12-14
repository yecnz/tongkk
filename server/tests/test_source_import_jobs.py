import asyncio
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException

import source_integrations as sources
from document_jobs import DocumentJobs


def analysis(complete=True):
    return {'markdown': '전체 슬라이드와 도형 해석', 'analysis': {
        'total_pages': 41, 'completed_pages': 41 if complete else 40,
        'detail_pages': 8, 'verified_pages': 2, 'failed_pages': [] if complete else [41],
        'uncertain_pages': [3], 'warnings': ['작은 글씨를 확인해 주세요.'], 'complete': complete}}


def fixture_jobs(tmp_path, monkeypatch, complete=True):
    async def process(_path, suffix, progress):
        assert suffix in ('.pdf', '.pptx', '.docx')
        progress({'stage': 'basic', 'total': 41, 'completed': 41, 'detail': 0, 'verified': 0})
        return analysis(complete)

    jobs = DocumentJobs(process, config_fingerprint=lambda: 'full-page-pipeline', storage_dir=tmp_path)
    monkeypatch.setattr(sources, 'document_jobs', lambda: jobs)
    return jobs


@pytest.mark.parametrize('mime,suffix', [(sources.MIMES[3], '.pdf'), (sources.MIMES[4], '.pptx'), (sources.MIMES[5], '.docx')])
def test_drive_documents_use_shared_jobs_instead_of_legacy_conversion(tmp_path, monkeypatch, mime, suffix):
    import main
    jobs = fixture_jobs(tmp_path, monkeypatch)
    validated = []
    monkeypatch.setattr(main, '_validate_upload_content', lambda data, ext: validated.append((data, ext)))
    monkeypatch.setattr(main, '_document_upload_limit', lambda _suffix: 1024)
    monkeypatch.setattr(main, 'convert_document_to_markdown', lambda *_a, **_k: pytest.fail('Legacy converter must not run'))
    context = {'course_id': str(uuid4()), 'connection_id': 'connection', 'revision': 1}

    async def scenario():
        def respond(request):
            if request.url.params.get('fields'):
                return httpx.Response(200, json={'name': '자료', 'mimeType': mime, 'modifiedTime': 'v1'})
            return httpx.Response(200, content=b'isolated-document')

        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            async def request(method, path, **kwargs):
                return await client.request(method, 'https://www.googleapis.com/drive/v3/'+path, **kwargs)
            imported = await sources.drive_document(SimpleNamespace(client=client, request=request, tokens={'access_token': 'fake'}),
                                                    'file', 'owner', context)
        assert imported['status'] == 'analyzing'
        await jobs.task
        saved, completed = jobs.get_context('owner', imported['import_id'])
        assert saved['course_id'] == context['course_id'] and saved['source_modified'] == 'v1'
        assert completed['result']['analysis']['total_pages'] == 41
        assert completed['status'] == 'completed'
        with pytest.raises(HTTPException) as error:
            jobs.get_context('other-owner', imported['import_id'])
        assert error.value.status_code == 404

    asyncio.run(scenario())
    assert validated == [(b'isolated-document', suffix)]


def test_partial_import_cannot_create_draft_and_retry_keeps_context(tmp_path, monkeypatch):
    jobs = fixture_jobs(tmp_path, monkeypatch, complete=False)
    saved = []
    context = {'provider': 'google-drive', 'course_id': str(uuid4()), 'connection_id': 'c',
               'revision': 1, 'title': '자료', 'source_modified': 'v1', 'external_id': 'file'}

    class Repo:
        async def _rpc(self, name, _params):
            if name == 'source_connection': return {'id': 'c', 'revision': 1, 'status': 'connected'}
            saved.append(name)

    async def scenario():
        job = jobs.create('owner', b'fake', '.pdf')
        import_id = jobs.attach_context('owner', job['id'], context)
        jobs.schedule(); await jobs.task
        with pytest.raises(HTTPException) as error:
            await sources.complete_import('google-drive', import_id, auth=('owner', 'jwt'), repo=Repo())
        assert error.value.status_code == 409
        assert not saved
        assert jobs.get('owner', job['id'])['result']['markdown'] == analysis()['markdown']
        retried = await sources.retry_import('google-drive', import_id, auth=('owner', 'jwt'), repo=Repo())
        assert retried['course_id'] == context['course_id'] and retried['job']['status'] == 'queued'
        await jobs.task

    asyncio.run(scenario())


@pytest.mark.parametrize('changed', [None, 'connection', 'source'])
def test_import_completion_rechecks_revision_and_preserves_original_course(tmp_path, monkeypatch, changed):
    jobs = fixture_jobs(tmp_path, monkeypatch)
    context = {'provider': 'google-drive', 'course_id': str(uuid4()), 'connection_id': 'c',
               'revision': 1, 'title': '자료', 'source_modified': 'v1', 'external_id': 'file'}
    writes = []

    class Repo:
        async def _rpc(self, name, params):
            if name == 'source_connection':
                return {'id': 'c', 'revision': 2 if changed == 'connection' else 1, 'status': 'connected'}
            assert name == 'source_draft_create'
            writes.append(params)
            return {'id': 'draft', 'status': 'ready'}

    class API:
        def __init__(self, *_args): pass
        async def request(self, *_args, **_kwargs):
            return httpx.Response(200, json={'modifiedTime': 'v2' if changed == 'source' else 'v1'})

    monkeypatch.setattr(sources, 'SourceClient', API)

    async def scenario():
        job = jobs.create('owner', b'fake', '.pdf')
        import_id = jobs.attach_context('owner', job['id'], context)
        jobs.schedule(); await jobs.task
        if changed:
            with pytest.raises(HTTPException) as error:
                await sources.complete_import('google-drive', import_id, auth=('owner', 'jwt'), repo=Repo())
            assert error.value.status_code == 409 and not writes
        else:
            draft = await sources.complete_import('google-drive', import_id, auth=('owner', 'jwt'), repo=Repo())
            assert draft['status'] == 'ready'
            assert writes[0]['p_course'] == context['course_id']
            assert writes[0]['p_markdown'] == analysis()['markdown']
            assert any('3' in message for message in writes[0]['p_notices'])

    asyncio.run(scenario())
