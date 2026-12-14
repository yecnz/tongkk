import asyncio
import copy
import pytest
from fastapi import HTTPException
from learning_sessions.service import digest
from test_learning_sessions import ready, create_request, USER


def test_explicit_prepared_version_opens_without_generation_and_preserves_old_pack():
    async def scenario():
        service, old = await ready()
        regenerated = copy.deepcopy(old['pack'])
        regenerated.update(id='new-pack', preparation_key=digest(['regenerated']))
        regenerated['content']['concepts'][0]['title'] = '새로 준비한 개념'
        lookup = service.repo.cached_pack
        async def cached(user, key):
            return copy.deepcopy(regenerated) if user == USER and key == regenerated['preparation_key'] else await lookup(user, key)
        service.repo.cached_pack = cached
        bundle, operation = await service.create(USER, 'jwt', create_request(prepared_pack_key=regenerated['preparation_key']))
        assert operation is None and bundle['session']['calls'] == 0
        assert bundle['pack']['content']['concepts'][0]['title'] == '새로 준비한 개념'
        assert (await service.repo.load(USER, old['session']['id']))['pack'] == old['pack']
        replay, _ = await service.create(USER, 'jwt', create_request(prepared_pack_key=regenerated['preparation_key']))
        assert replay['session']['id'] == bundle['session']['id']
        with pytest.raises(HTTPException) as mismatch:
            await service.create(USER, 'jwt', create_request(prepared_pack_key=regenerated['preparation_key'], concept_count=3))
        assert mismatch.value.detail['error_code'] == 'SOURCE_CHANGED'
        with pytest.raises(HTTPException) as missing:
            await service.create(USER, 'jwt', create_request(prepared_pack_key=digest(['other-owner'])))
        assert missing.value.status_code == 404
    asyncio.run(scenario())
