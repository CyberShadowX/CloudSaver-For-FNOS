"""In-memory adaptations for the two identical CloudSaver 0.9.3 web builds."""
from __future__ import annotations

import hashlib
import re
from pathlib import Path

VERSION = Path(__file__).with_name('VERSION').read_text(encoding='ascii').strip()
if not re.fullmatch(r'\d+\.\d+\.\d+', VERSION):
    raise ValueError("Invalid package version")
HOME = 'Home-C5J6maPc.js'
STORE = 'resource-o7PGk_Dx.js'
CARDS = 'ResourceList-Cd-bX7-g.js'
TABS = 'ResourceList-Co8tAmBT.js'
DESKTOP = 'SearchChannelSettings-GDaL753N.js'
MOBILE = 'Setting-2JLtZ4n0.js'
HELPER_URL = '/_CloudSaver/channel_view.mjs'
DIGESTS = {
    HOME: '6b3d615501c5d7978795db9000c13dd1217da0d306d2a66e31ed88f4afdf4240',
    STORE: 'cf09aa99bfff58cbfe1233a54bc946a72adadd8f6a989ec21eab00d8d69cc912',
    CARDS: '353b484e9ddf3b2415fe0216ce50b06ecef0642fc8d37824e93a2d7a0cbea291',
    TABS: 'c406cc069c51979414d6b50cfcce516cab95f7ba46597ac8391213751ef51109',
    DESKTOP: '5990abc8ffaeebdbbab3f74ba4ad6ba2942c18c44fa68112a745d4600b3e9246',
    MOBILE: 'e8413e5d986dfee4e7a073b8e60f170a0b6188a42bf17cd4fd0a0175abee3a9e',
    'sw.js': '6e971a0d220d64d754a723275e25016ec6f247ec600ea871ec5a0d845290bd62',
}
# Carry the latest-page marker through response mapping and the refresh cache.
# Untagged empty keyword results stay hidden. Keep the upstream cancel guards.
EDITS = {
    HOME: (
        ('{class:"version"},"v"+y(l(We).version)',
         '{class:"version",style:{whiteSpace:"nowrap",fontSize:"12px"},title:"上游 CloudSaver v"+y(l(We).version)},"飞牛 ' + VERSION + '"'),
    ),
    STORE: (
        ('Be=e=>{var t,r,s,a;return{', 'Be=e=>{var t,r,s,a;return{fnChannel:e?.fnChannel,'),
        ('filter(r=>r.list.length>0)', 'filter(r=>r.list.length>0||r.fnChannel)'),
        ('...r,loading:!1})),lastUpdateTime:e.lastUpdateTime',
         '...r,fnPriorCache:e.fnView!==2||!!r.fnPriorCache,loading:!1})),lastUpdateTime:e.lastUpdateTime'),
        ('localStorage.setItem(L.RESOURCE_RESULT_CACHE,JSON.stringify({list:e.resources,'
         'lastUpdateTime:e.lastUpdateTime,resultMeta:e.resultMeta}))',
         'fnCS.remember(L.RESOURCE_RESULT_CACHE,e,p)'),
        ('Ze=(e,t={})=>e.list.length>0', 'Ze=(e,t={})=>e.fnChannel||e.list.length>0'),
        ('searchResourcesWaitAll(e,t){', 'searchResourcesWaitAll(e,t,plan){'),
        ('this.resources=W(s),R(this)', 'this.resources=W(fnCS.complete(s,plan,e)),R(this)'),
        ('this.searchResourcesWaitAll(n,s)}catch', 'this.searchResourcesWaitAll(n,s,c.data.channels)}catch'),
        ('y(this,s)&&(R(this),', 'y(this,s)&&(this.resources=fnCS.complete(this.resources,a,e),R(this),'),
        # Do not advance the cursor, overwrite previous results, or mark the
        # last resource when the request failed. Upstream finally clears busy.
        ('if(t){const l=this.resources.findIndex(', 'if(t){const warning=fnCS.pageWarning(u[0],n);'
                                                  'if(warning){p.warning(warning);return}'
                                                  'const l=this.resources.findIndex('),
        ('this.resources[l].nextMessageId=', 'this.resources[l].fnChannel=fnCS.pageNotice(this.resources[l],u[0]),'
                                              'this.resources[l].nextMessageId='),
        ('u[0].list.length===0&&u[0].hasMore&&p.warning(',
         'u[0].list.length===0&&!u[0].fnChannel&&u[0].hasMore&&p.warning('),
    ),
    CARDS: (
        ('"数据来源：最新资源刷新"', '"数据来源：最新资源刷新"+fnCS.summary(i.resources)'),
        ('"("+f(L.list.length)+")"', 'fnCS.count(L)'),
        ('"("+f(ee.list.length)+")"', 'fnCS.count(ee)'),
        # Compiled Vue blocks require actual VNodes in every slot, even when
        # the notice or button is absent. Use the existing comment factory.
        ('u("div",_n,[a("div"', 'u("div",_n,[L.fnChannel?t(fnCS.ChannelNotice,'
                                '{makeNode:a,group:L},null,8,["group"]):v("",!0),a("div"'),
        ('a("div",qn,[t(r,', 'a("div",qn,[L.fnChannel&&!L.hasMore?v("",!0):t(r,'),
        ('default:e(ee=>[t(re,{data:ee.row.list', 'default:e(ee=>[ee.row.fnChannel?t(fnCS.ChannelNotice,'
                                                  '{makeNode:a,group:ee.row},null,8,["group"]):v("",!0),'
                                                  'ee.row.list.length?t(re,{data:ee.row.list'),
        ('["data"]),a("div",Ca,[t(H,', '["data"]):v("",!0),a("div",Ca,['
                                       'ee.row.fnChannel&&!ee.row.hasMore?v("",!0):t(H,'),
    ),
    TABS: (
        ('title:W.channelInfo.name', 'title:W.channelInfo.name+(W.fnChannel&&!W.list.length?fnCS.count(W):"")'),
        ('W.id===p(j)?(m(),J(As,', 'W.id===p(j)&&W.fnChannel?g(fnCS.ChannelNotice,'
                                   '{makeNode:v,group:W,loadMore:()=>p(U).searchResources("",!0,W.id)},'
                                   'null,8,["group","loadMore"]):O("",!0),'
                                   'W.id===p(j)&&!(W.fnChannel&&!W.list.length)?(m(),J(As,'),
        ('`最新资源刷新 · ${U.lastUpdateTime}`', 'U.resources.some(w=>w.fnPriorCache)?'
                                              '"旧版缓存，请点击刷新获取频道和外链":`最新资源刷新 · ${U.lastUpdateTime}`'),
    ),
    DESKTOP: (
        ('return e==="valid"?"有效"', 'return e==="limited"?"存在 · 无公开预览":e==="valid"?"有效"'),
        ('return e==="valid"?"success"', 'return e==="limited"?"warning":e==="valid"?"success"'),
        ('l(h,{label:"有效",value:"valid"})', 'l(h,{label:"有效",value:"valid"}),'
                                              'l(h,{label:"无公开预览",value:"limited"})'),
        ('h.valid)return!', 'h.valid&&h.previewAvailable===false)return !a.name.trim()&&h.channelName&&'
                            '(a.name=h.channelName),P(a,{channelName:h.channelName,message:h.message,status:"limited"}),'
                            'e.silent||y.warning(h.message),"limited";if(h.valid)return!'),
        ('total:0,valid:0', 'total:0,valid:0,limited:0'),
        ('total:a.length,valid:0', 'total:a.length,valid:0,limited:0'),
        ('，异常 ${o}，超时', '，无公开预览 ${S.value.limited}，异常 ${o}，超时'),
        ('y[o||m?"warning"', 'y[o||m||S.value.limited?"warning"'),
        ('d(S.value.valid)+"，异常', 'd(S.value.valid)+"，无公开预览 "+d(S.value.limited)+"，异常'),
    ),
    MOBILE: (
        ('return e==="valid"?"有效"', 'return e==="limited"?"存在 · 无公开预览":e==="valid"?"有效"'),
        ('i.valid)return!', 'i.valid&&i.previewAvailable===false)return !a.name.trim()&&i.channelName&&'
                            '(a.name=i.channelName),F(y,{status:"limited",message:i.message,channelName:i.channelName},t),'
                            'e.silent||c({type:"warning",message:i.message}),!1;if(i.valid)return!'),
        ('let e=0,t=0,s=0;', 'let e=0,t=0,s=0,limited=0;'),
        ('?e+=1:D(i).status===', '?e+=1:D(i).status==="limited"?limited+=1:D(i).status==='),
        ('type:t>0||s>0?', 'type:limited||t>0||s>0?'),
        (' 个，超时 ${t}', ' 个，无公开预览 ${limited} 个，超时 ${t}'),
    ),
}


def replace_once(source: str, old: str, new: str) -> str:
    if source.count(old) != 1:
        raise ValueError("CloudSaver channel view differs from the pinned build")
    return source.replace(old, new, 1)


def adapt(name: str, source: str) -> bytes:
    for old, new in EDITS[name]:
        source = replace_once(source, old, new)
    if name in (STORE, CARDS, TABS):
        source = f'import * as fnCS from "{HELPER_URL}";\n' + source
    return source.encode("utf-8")


def prepare(root: Path) -> dict[str, bytes]:
    """Never edit the installed runtime or apply rewrites to unknown builds."""
    if not (root / "assets" / STORE).is_file():
        return {}
    paths = {name: root / "assets" / name for name in EDITS}
    paths["sw.js"] = root / "sw.js"
    originals = {}
    for name, path in paths.items():
        if not path.resolve(strict=True).is_relative_to(root) or path.stat().st_size > 128 * 1024:
            raise ValueError("Unexpected channel asset path or size")
        data = path.read_bytes()
        if hashlib.sha256(data).hexdigest() != DIGESTS[name]:
            raise ValueError("Unexpected channel asset digest")
        originals[name] = data.decode("utf-8")
    assets = {"/assets/" + name: adapt(name, originals[name]) for name in EDITS}
    # Workbox precaches hashed filenames indefinitely. Only change revisions
    # for the adapted modules, including the shared helper on HTTPS installs.
    worker = originals["sw.js"]
    for url, data in assets.items():
        key = 'url:"' + url.lstrip("/") + '",revision:'
        worker = replace_once(worker, key + 'null', key + '"' + hashlib.sha256(data).hexdigest() + '"')
    helper = Path(__file__).with_name("channel_view.mjs")
    if helper.is_symlink() or not helper.is_file():
        raise ValueError("Channel view helper is unavailable")
    assets[HELPER_URL] = helper.read_bytes()
    revision = hashlib.sha256(assets[HELPER_URL]).hexdigest()
    start = 'precacheAndRoute(['
    worker = replace_once(worker, start, start + '{url:"' + HELPER_URL + '",revision:"' + revision + '"},')
    assets["/sw.js"] = worker.encode("utf-8")
    return assets
