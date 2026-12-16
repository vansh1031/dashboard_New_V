// Shared camera angle state — declared at true top-level (outside the
// IIFE) so both the main 3D-scene code below and the 2D/3D-toggle code
// further down can read/write the same variables. Declaring them with
// `let` INSIDE the IIFE made them invisible once other blocks got merged
// into it and threw "camTheta is not defined" on load, silently
// breaking the 2D/3D buttons.
let camTheta, camPhi, camDist;

(function(){
  // ============================================================
  // Bundled factory 3D assets — low-poly, Draco-compressed GLBs,
  // loaded with the official Three.js GLTFLoader + DRACOLoader.
  // ============================================================
  const FACTORY_ASSETS = [
    {id:'cnc',      name:'CNC Machine',        file:'assets/models/cnc-machine.glb',               color:'#334155'},
    {id:'arm',      name:'Robotic Arm',        file:'assets/models/robotic-arm.glb',                color:'#EA580C'},
    {id:'indmill',  name:'Industrial Milling', file:'assets/models/industrial-milling-machine.glb', color:'#4C1D95'},
    {id:'mill',     name:'Milling Machine',    file:'assets/models/milling-machine-corded.glb',     color:'#0F766E'},
  ];
  const FACTORY_TEMPLATES = {}; // id -> {wrapper, halfHeight} once loaded
  const counters = {};
  let ASSET_LIST = FACTORY_ASSETS.slice(); // built-ins + custom assets fetched from the server
  const CUSTOM_ASSET_META = {}; // assetKey -> {dbId}

  // Which asset types have PART-level sensors defined server-side (see
  // db.js — currently cnc/arm ship with a parts list; a
  // type with none, or a not-yet-loaded custom upload, just falls back
  // to whole-model behaviour everywhere below). Populated once at start
  // by primePartsCapability() so every other lookup can stay synchronous.
  const partsCapable = {}; // assetType -> boolean

  // ============================================================
  // Persistence — real backend (Express + SQLite, see server.js/db.js).
  // Every placed model and every relationship lives server-side; a page
  // refresh (from any browser/device pointed at this server) re-fetches
  // the scene from /api/state and rebuilds it.
  // ============================================================
  const API_BASE = '/api';

  async function apiJson(path, opts){
    const res = await fetch(API_BASE + path, Object.assign({headers: authHeaders({'Content-Type':'application/json'})}, opts||{}));
    if(!res.ok){ const e = await res.json().catch(()=>({error:'Request failed'})); throw new Error(e.error||'Request failed'); }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  function fmtWhen(iso){
    if(!iso) return '—';
    const d = new Date(iso.replace(' ','T')+'Z');
    if(isNaN(d.getTime())) return iso;
    return d.toLocaleString();
  }

  // ============================================================
  // Auth — bearer-token session cached in localStorage. Anyone can view
  // the scene; placing/moving/connecting/removing models requires being
  // signed in; uploading components, editing spec sheets, clearing the
  // scene, and managing users requires the admin role.
  // ============================================================
  let authToken = localStorage.getItem('echo_token') || null;
  let currentUser = null; // {id, username, role} | null

  function authHeaders(extra){
    const h = Object.assign({}, extra || {});
    if(authToken) h['Authorization'] = 'Bearer ' + authToken;
    return h;
  }
  function isAdmin(){ return !!currentUser && currentUser.role === 'admin'; }
  function isSignedIn(){ return !!currentUser; }

  async function apiFetchMe(){
    // no token needed: the server opens the app already signed in (no login screen)
    try{
      const res = await fetch(API_BASE + '/auth/me', {headers: authHeaders()});
      const data = await res.json();
      currentUser = data.user;
      if(!currentUser && authToken){ authToken = null; localStorage.removeItem('echo_token'); }
      return currentUser;
    }catch(e){ currentUser = null; return null; }
  }
  function setSession(token, user){
    authToken = token; currentUser = user;
    localStorage.setItem('echo_token', token);
  }
  function clearSession(){
    authToken = null; currentUser = null;
    localStorage.removeItem('echo_token');
  }

  // Each plant has its own scene: these calls are scoped to the open plant
  // (currentActivePlant, e.g. 'alpha'). See GET/DELETE /api/state?site=.
  function siteQuery(){ return '?site=' + encodeURIComponent(currentActivePlant || 'alpha'); }

  async function apiGetState(){
    const res = await fetch(API_BASE + '/state' + siteQuery());
    if(!res.ok) throw new Error('Failed to load scene state (' + res.status + ')');
    return res.json();
  }
  async function apiCreateNode(type, name, x, z){
    const res = await fetch(API_BASE + '/nodes', {
      method:'POST', headers: authHeaders({'Content-Type':'application/json'}),
      body: JSON.stringify({type, name, x, z, site: currentActivePlant || 'alpha'})
    });
    if(res.status === 401){ requireSignIn(); throw new Error('Sign in required'); }
    if(!res.ok) throw new Error('Failed to save model (' + res.status + ')');
    return res.json(); // {id, type, name, x, z}
  }
  async function apiMoveNode(id, x, z){
    try{
      await fetch(API_BASE + '/nodes/' + id, {
        method:'PATCH', headers: authHeaders({'Content-Type':'application/json'}),
        body: JSON.stringify({x, z})
      });
    }catch(e){ console.warn('Failed to save position', e); }
  }
  async function apiScaleNode(id, scale){
    try{
      await fetch(API_BASE + '/nodes/' + id, {
        method:'PATCH', headers: authHeaders({'Content-Type':'application/json'}),
        body: JSON.stringify({scale})
      });
    }catch(e){ console.warn('Failed to save size', e); }
  }
  async function apiRotateNode(id, rY){
    try{
      await fetch(API_BASE + '/nodes/' + id, {
        method:'PATCH', headers: authHeaders({'Content-Type':'application/json'}),
        body: JSON.stringify({rY})
      });
    }catch(e){ console.warn('Failed to save rotation', e); }
  }
  async function apiDeleteNode(id){
    try{ await fetch(API_BASE + '/nodes/' + id, {method:'DELETE', headers: authHeaders()}); }
    catch(e){ console.warn('Failed to delete model', e); }
  }
  async function apiCreateRelationship(fromId, toId, label, fromPartKey, toPartKey){
    const res = await fetch(API_BASE + '/relationships', {
      method:'POST', headers: authHeaders({'Content-Type':'application/json'}),
      body: JSON.stringify({fromId, toId, label, fromPartKey: fromPartKey||null, toPartKey: toPartKey||null})
    });
    if(res.status === 401){ requireSignIn(); throw new Error('Sign in required'); }
    if(!res.ok) throw new Error('Failed to save relationship (' + res.status + ')');
    return res.json(); // {id, fromId, toId, label}
  }
  async function apiDeleteRelationship(id){
    try{ await fetch(API_BASE + '/relationships/' + id, {method:'DELETE', headers: authHeaders()}); }
    catch(e){ console.warn('Failed to delete relationship', e); }
  }
  async function apiClearState(){
    try{ await fetch(API_BASE + '/state' + siteQuery(), {method:'DELETE', headers: authHeaders()}); }
    catch(e){ console.warn('Failed to clear scene', e); }
  }

  // Custom (previously-uploaded) component asset API — read/delete only.
  // Uploading new components is no longer exposed in the UI.
  async function apiListCustomAssets(){
    const res = await fetch(API_BASE + '/assets/custom');
    if(!res.ok) throw new Error('Failed to load custom assets');
    return res.json();
  }
  async function apiDeleteCustomAsset(dbId){
    const res = await fetch(API_BASE + '/assets/custom/' + dbId, {method:'DELETE', headers: authHeaders()});
    if(!res.ok){ const data = await res.json().catch(()=>({})); throw new Error(data.error || 'Delete failed'); }
  }

  // Component detail-sheet API (the "in-depth tab" for a placed model)
  async function apiGetDetails(assetType){
    const res = await fetch(API_BASE + '/assets/details/' + encodeURIComponent(assetType));
    if(!res.ok) return null;
    return res.json();
  }
  async function apiSaveDetails(assetType, payload){
    const res = await fetch(API_BASE + '/assets/details/' + encodeURIComponent(assetType), {
      method:'PUT', headers: authHeaders({'Content-Type':'application/json'}),
      body: JSON.stringify(payload)
    });
    if(res.status === 401){ requireSignIn(); throw new Error('Sign in required'); }
    if(!res.ok) throw new Error('Failed to save details');
    return res.json();
  }

  // Sensor config (per asset TYPE — the sensor's name/unit + red/yellow/green
  // thresholds) and readings (per placed NODE — the current live/simulated value).
  async function apiGetSensorConfig(assetType){
    const res = await fetch(API_BASE + '/sensors/config/' + encodeURIComponent(assetType));
    if(!res.ok) return null;
    return res.json();
  }
  async function apiSaveSensorConfig(assetType, payload){
    const res = await fetch(API_BASE + '/sensors/config/' + encodeURIComponent(assetType), {
      method:'PUT', headers: authHeaders({'Content-Type':'application/json'}),
      body: JSON.stringify(payload)
    });
    if(res.status === 401){ requireSignIn(); throw new Error('Sign in required'); }
    const data = await res.json().catch(()=>({}));
    if(!res.ok) throw new Error(data.error || 'Failed to save thresholds');
    return data;
  }
  async function apiGetSensorReading(nodeId){
    const res = await fetch(API_BASE + '/sensors/reading/' + nodeId);
    if(!res.ok) return null;
    return res.json();
  }
  async function apiSetSensorReading(nodeId, value){
    const res = await fetch(API_BASE + '/sensors/reading/' + nodeId, {
      method:'POST', headers: authHeaders({'Content-Type':'application/json'}),
      body: JSON.stringify({value})
    });
    if(res.status === 401){ requireSignIn(); throw new Error('Sign in required'); }
    const data = await res.json().catch(()=>({}));
    if(!res.ok) throw new Error(data.error || 'Failed to save reading');
    return data;
  }
  async function apiGetAllReadings(){
    const res = await fetch(API_BASE + '/sensors/readings');
    if(!res.ok) return [];
    return res.json();
  }

  // Sensor source mapping (admin) — links a placed node to a stable
  // external key, e.g. a SensorSim tag, so a live pusher never needs to
  // know the internal node id.
  async function apiGetSensorSource(nodeId){
    const res = await fetch(API_BASE + '/sensors/source/' + nodeId, {headers: authHeaders()});
    if(!res.ok) return null;
    return res.json();
  }
  async function apiSaveSensorSource(nodeId, sourceKey, protocol){
    const res = await fetch(API_BASE + '/sensors/source/' + nodeId, {
      method:'PUT', headers: authHeaders({'Content-Type':'application/json'}),
      body: JSON.stringify({sourceKey, protocol})
    });
    if(res.status === 401){ requireSignIn(); throw new Error('Sign in required'); }
    const data = await res.json().catch(()=>({}));
    if(!res.ok) throw new Error(data.error || 'Failed to link source');
    return data;
  }
  async function apiDeleteSensorSource(nodeId){
    await fetch(API_BASE + '/sensors/source/' + nodeId, {method:'DELETE', headers: authHeaders()});
  }

  // Per-component-part sensors — the sensor *catalog* (definitions) is
  // separate from the physical *parts* (currently: the CNC Machine's 14
  // clickable parts); which sensor "belongs" to which part is an explicit
  // admin-set match, not assumed. Readings are per placed node + part,
  // refreshed live by the server's built-in simulator for matched parts.
  async function apiGetPartsList(nodeId, assetType){
    return await apiJson(`/parts/list/${assetType}/${nodeId}`);
  }
  async function apiMatchPartSensor(nodeId, assetType, partKey, sensorId){
    const res = await fetch(API_BASE + '/parts/match/' + encodeURIComponent(assetType) + '/' + encodeURIComponent(partKey) + '/' + encodeURIComponent(nodeId), {
      method:'PUT', headers: authHeaders({'Content-Type':'application/json'}),
      body: JSON.stringify({sensorId})
    });
    if(res.status === 401){ requireSignIn(); throw new Error('Sign in required'); }
    const data = await res.json().catch(()=>({}));
    if(!res.ok) throw new Error(data.error || 'Failed to match sensor');
    return data;
  }
  async function apiGetSensorCatalog(assetType){
    const res = await fetch(API_BASE + '/sensors/catalog/' + encodeURIComponent(assetType));
    if(!res.ok) return [];
    return res.json();
  }
  async function apiCreateSensorCatalog(assetType, payload){
    const res = await fetch(API_BASE + '/sensors/catalog/' + encodeURIComponent(assetType), {
      method:'POST', headers: authHeaders({'Content-Type':'application/json'}),
      body: JSON.stringify(payload)
    });
    if(res.status === 401){ requireSignIn(); throw new Error('Sign in required'); }
    const data = await res.json().catch(()=>({}));
    if(!res.ok) throw new Error(data.error || 'Failed to create sensor');
    return data;
  }
  async function apiUpdateSensorCatalog(assetType, sensorId, payload){
    const res = await fetch(API_BASE + '/sensors/catalog/' + encodeURIComponent(assetType) + '/' + sensorId, {
      method:'PUT', headers: authHeaders({'Content-Type':'application/json'}),
      body: JSON.stringify(payload)
    });
    if(res.status === 401){ requireSignIn(); throw new Error('Sign in required'); }
    const data = await res.json().catch(()=>({}));
    if(!res.ok) throw new Error(data.error || 'Failed to save sensor');
    return data;
  }
  async function apiDeleteSensorCatalog(assetType, sensorId){
    const res = await fetch(API_BASE + '/sensors/catalog/' + encodeURIComponent(assetType) + '/' + sensorId, {method:'DELETE', headers: authHeaders()});
    if(res.status === 401){ requireSignIn(); throw new Error('Sign in required'); }
    if(!res.ok){ const data = await res.json().catch(()=>({})); throw new Error(data.error || 'Failed to delete sensor'); }
  }
  async function apiGetPartReadings(nodeId){
    const res = await fetch(API_BASE + '/parts/readings/' + nodeId);
    if(!res.ok) return [];
    return res.json();
  }

  const dracoLoader = new THREE.DRACOLoader();
  dracoLoader.setDecoderPath('vendor/draco/'); // bundled locally — no internet needed
  const gltfLoader = new THREE.GLTFLoader();
  gltfLoader.setDRACOLoader(dracoLoader);

  // A material counts as "uncoloured" if it has no texture map and its base
  // colour is (at or near) the glTF/three.js default white. Several of our
  // bundled GLBs export bare `pbrMetallicRoughness: {}` materials with no
  // baseColorFactor at all, which three.js loads as flat white — that's the
  // "no colour" bug. We tint those (and only those) with the asset's colour,
  // and leave anything that already has an authored colour or texture alone.
  function isUncolouredMaterial(m){
    if(m.map) return false;
    const c = m.color;
    if(!c) return false;
    return c.r > 0.95 && c.g > 0.95 && c.b > 0.95;
  }

  function countVertices(root){
    let total = 0;
    root.traverse(o=>{
      if(o.isMesh && o.geometry){
        const pos = o.geometry.attributes && o.geometry.attributes.position;
        if(pos) total += pos.count;
      }
    });
    return total;
  }

  function prepareLoadedModel(root, asset){
    // Safety net for the "invisible model" bug: GLTFLoader can resolve
    // successfully even when one or more Draco-compressed primitives failed
    // to decode into real geometry (0 vertices). That previously rendered as
    // nothing (CNC) or as only a leftover sub-part (the "sphere" that showed
    // up instead of the milling machine). Treat that as a load failure so
    // the caller can retry instead of silently showing a broken model.
    const vertCount = countVertices(root);
    if(vertCount === 0){
      throw new Error('Decoded model has zero vertices: ' + asset.file);
    }

    let meshI = 0;
    root.traverse(o=>{
      if(o.isMesh && o.material){
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach(m=>{
          if(asset.id === 'arm'){
            const armCol = (meshI % 2 === 0) ? '#EA580C' : '#2D3748';
            m.color.set(armCol);
            if('metalness' in m) m.metalness = 0.35;
            if('roughness' in m) m.roughness = 0.45;
          } else if(isUncolouredMaterial(m)){
            m.color.set(asset.color);
            if('metalness' in m) m.metalness = 0.15;
            if('roughness' in m) m.roughness = 0.7;
          }
        });
        meshI++;
      }
    });

    // Scale FIRST, then measure the (now-scaled) box and recenter using
    // that. Recentering with the raw box and scaling afterwards (the old
    // order) is wrong: an Object3D's own `position` is a translation
    // applied in its *parent's* space, and is not itself affected by that
    // object's own `scale`. So a large raw-unit recenter offset survives
    // completely unscaled while the geometry shrinks around it — which is
    // exactly what was flinging the CNC machine ~70 units below the floor
    // and the milling machine ~6 units below it. Harmless on small,
    // already-tidy meshes, but breaks badly on real assets with deep,
    // un-baked node hierarchies (huge nested translations/scales).
    const rawBox = new THREE.Box3().setFromObject(root);
    const rawSize = new THREE.Vector3(); rawBox.getSize(rawSize);
    const maxDim = Math.max(rawSize.x, rawSize.y, rawSize.z) || 1;
    const scale = 1.5 / maxDim;
    root.scale.setScalar(scale);

    const scaledBox = new THREE.Box3().setFromObject(root);
    const scaledCenter = new THREE.Vector3(); scaledBox.getCenter(scaledCenter);
    root.position.sub(scaledCenter);

    const wrapper = new THREE.Group();
    wrapper.add(root);
    const finalBox = new THREE.Box3().setFromObject(wrapper);
    const finalSize = new THREE.Vector3(); finalBox.getSize(finalSize);
    return {wrapper, halfHeight: (finalSize.y/2) || 0.5};
  }

  function loadFactoryAsset(asset){
    return new Promise((resolve, reject)=>{
      gltfLoader.load(asset.file, gltf=>{
        try{
          resolve(prepareLoadedModel(gltf.scene, asset));
        }catch(e){
          reject(e);
        }
      }, undefined, err=> reject(err));
    });
  }

  async function loadFactoryAssetWithRetry(asset, attempts){
    let lastErr;
    for(let i=0;i<attempts;i++){
      try{
        return await loadFactoryAsset(asset);
      }catch(e){
        lastErr = e;
        console.warn('Retrying factory asset ('+(i+1)+'/'+attempts+'):', asset.file, e.message);
      }
    }
    throw lastErr;
  }

  // ============================================================
  // Palette UI
  // ============================================================
  const factoryAssetList = document.getElementById('factoryAssetList');
  const pendingPlacements = {}; // id -> array of {x,z} waiting for the model to finish loading

  function placeQueuedFor(assetId){
    const queue = pendingPlacements[assetId];
    if(!queue || !queue.length) return;
    queue.forEach(pt=> spawnNode(assetId, pt.x, pt.z));
    pendingPlacements[assetId] = [];
  }

  let palDrag = null;   // { asset, x0, y0, ghost, moved }
  function startPaletteDrag(asset, el, e){
    palDrag = { asset, x0: e.clientX, y0: e.clientY, ghost: null, moved: false };
    const move = ev=>{
      if(!palDrag) return;
      if(!palDrag.moved && Math.hypot(ev.clientX-palDrag.x0, ev.clientY-palDrag.y0) < 6) return;
      if(!palDrag.moved){
        palDrag.moved = true;
        const g = document.createElement('div');
        g.className = 'pal-ghost';
        g.innerHTML = '<span class="pal-swatch" style="background:'+asset.color+'"></span>'+asset.name;
        document.body.appendChild(g);
        palDrag.ghost = g;
        document.body.classList.add('pal-dragging');
      }
      palDrag.ghost.style.transform = 'translate('+(ev.clientX+12)+'px,'+(ev.clientY+12)+'px)';
      const r = renderer.domElement.getBoundingClientRect();
      const over = ev.clientX>=r.left && ev.clientX<=r.right && ev.clientY>=r.top && ev.clientY<=r.bottom;
      palDrag.ghost.classList.toggle('ok', over);
    };
    const up = ev=>{
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', up);
      const d = palDrag; palDrag = null;
      document.body.classList.remove('pal-dragging');
      if(d && d.ghost) d.ghost.remove();
      if(!d || ev.type === 'pointercancel') return;
      if(!isSignedIn()){ requireSignIn(); return; }
      const r = renderer.domElement.getBoundingClientRect();
      let cx = ev.clientX, cy = ev.clientY;
      if(!d.moved){ cx = r.left + r.width/2; cy = r.top + r.height/2; }       // click: middle of the view
      else if(cx<r.left || cx>r.right || cy<r.top || cy>r.bottom) return;      // let go outside the floor
      raycaster.setFromCamera(ndcFromEvent({clientX: cx, clientY: cy}), camera);
      const pt = new THREE.Vector3();
      if(raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0,1,0), 0), pt)){
        if(!d.moved){ pt.x += (Math.random()-0.5)*0.6; pt.z += (Math.random()-0.5)*0.6; }   // repeated clicks don't stack
        spawnNode(d.asset.id, pt.x, pt.z);
      }
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
  }

  function addFactoryPaletteItem(asset){
    const el = document.createElement('div');
    el.className = 'pal-item pal-item-loading';
    el.draggable = false;
    el.dataset.assetId = asset.id;
    const tag = asset.custom ? '<span class="sub" style="color:var(--violet)">Custom · </span>' : '';
    el.innerHTML = '<div class="pal-swatch" style="background:'+asset.color+'"></div>'
      + '<div style="flex:1;min-width:0;"><span class="lbl">'+asset.name+'</span><span class="sub" data-role="status">'+tag+'Loading model…</span></div>'
      + (asset.custom ? '<button class="pal-del" data-role="del" title="Remove from library">×</button>' : '');
    factoryAssetList.appendChild(el);

    // Drag the card onto the factory floor: the machine is placed exactly where it is let go
    // (mouse, touch and pen alike). A plain click places it in the middle of the current view.
    el.addEventListener('dragstart', e=> e.preventDefault());
    el.addEventListener('pointerdown', e=>{
      if(e.button !== 0 || e.target.closest('[data-role="del"]')) return;
      if(!FACTORY_TEMPLATES[asset.id]) return;
      e.preventDefault();
      startPaletteDrag(asset, el, e);
    });

    if(asset.custom){
      const delBtn = el.querySelector('[data-role="del"]');
      if(delBtn){
        if(!isAdmin()) delBtn.classList.add('hidden');
        delBtn.addEventListener('click', async e=>{
          e.stopPropagation();
          if(!confirm('Remove "'+asset.name+'" from the shared library? This only works if no placed models use it.')) return;
          try{
            await apiDeleteCustomAsset(CUSTOM_ASSET_META[asset.id].dbId);
            el.remove();
            ASSET_LIST = ASSET_LIST.filter(a=>a.id!==asset.id);
            delete FACTORY_TEMPLATES[asset.id];
          }catch(err){
            alert(err.message);
          }
        });
      }
    }

    return el;
  }

  async function loadAllFactoryAssets(){
    // Pull in any custom (uploaded) assets from the server first, so the
    // palette shows the full shared library from the start.
    try{
      const custom = await apiListCustomAssets();
      custom.forEach(a=>{
        CUSTOM_ASSET_META[a.assetKey] = {dbId: a.id};
        ASSET_LIST.push({id: a.assetKey, name: a.name, file: a.url, color: a.color, custom:true});
      });
    }catch(e){ console.warn('Could not load custom assets:', e); }

    // Show every palette entry immediately as "Loading…", but actually
    // decode the GLBs one at a time. Firing several at the shared
    // DRACOLoader simultaneously was the main cause of models loading
    // "successfully" but empty.
    const statusEls = {};
    ASSET_LIST.forEach(asset=>{
      const el = addFactoryPaletteItem(asset);
      statusEls[asset.id] = el.querySelector('[data-role="status"]');
      el.__el = el;
    });

    for(const asset of ASSET_LIST){
      const statusEl = statusEls[asset.id];
      const el = factoryAssetList.querySelector('[data-asset-id="'+asset.id+'"]');
      try{
        const prepared = await loadFactoryAssetWithRetry(asset, 2);
        FACTORY_TEMPLATES[asset.id] = prepared;
        el.classList.remove('pal-item-loading');
        statusEl.textContent = asset.custom ? 'Custom · Drag to place' : 'Drag to place';
        placeQueuedFor(asset.id);
      }catch(err){
        console.error('Factory asset failed:', asset.file, err);
        el.classList.remove('pal-item-loading');
        el.classList.add('pal-item-error');
        statusEl.textContent = 'Failed to load';
      }
    }
  }

  // Fetches each asset type's parts list once so partsCapable[] is ready
  // before any selection/connect/poll logic needs to ask "does this node
  // support part-level relationships and sensors, or only whole-model?"
  async function primePartsCapability(){
    await Promise.all(ASSET_LIST.map(async asset=>{
      try{
        const list = await apiGetPartsList(0, asset.id);
        console.log(`primePartsCapability for ${asset.id}: fetched ${list.length} parts`);
        partsCapable[asset.id] = list.length > 0;
        if(list.length){
          const byKey = {}; list.forEach(p=> byKey[p.partKey] = p);
          partsListCache[asset.id] = {list, byKey};
        }
      }catch(e){ 
        console.error(`primePartsCapability failed for ${asset.id}:`, e);
        partsCapable[asset.id] = false; 
      }
    }));
  }

  // ============================================================
  // Three.js scene
  // ============================================================
  const container = document.getElementById('canvas3D');
  const labelLayer = document.getElementById('labelLayer');
  const loadingOverlay = document.getElementById('loadingOverlay');
  const emptyState = document.getElementById('emptyState');
  const statSelected = document.getElementById('statSelected');
  const clearBtn = document.getElementById('clearBtn');
  
  const partFloatingCard = document.getElementById('partFloatingCard');
  const pfcMachineName = document.getElementById('pfcMachineName');
  const pfcList = document.getElementById('pfcList');
  const pfcSensorName = document.getElementById('pfcSensorName');
  const pfcValue = document.getElementById('pfcValue');
  const pfcUnit = document.getElementById('pfcUnit');
  const pfcNeedle = document.getElementById('pfcNeedle');
  const pfcBtnConfig = document.getElementById('pfcBtnConfig');

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xF3F5F9);
  scene.fog = new THREE.Fog(0xF3F5F9, 14, 34);

  const camera = new THREE.PerspectiveCamera(45, container.clientWidth/container.clientHeight, 0.1, 200);
  const renderer = new THREE.WebGLRenderer({antialias:true, alpha:false});
  // the page may be zoomed to fit a big screen (EdgeAIFit): render sharp at the zoomed size
  const fitZoom = () => (window.EdgeAIFit ? EdgeAIFit.zoom() : 1);
  renderer.setPixelRatio(Math.min((window.devicePixelRatio || 1) * fitZoom(), 2.5));
  addEventListener('resize', () => renderer.setPixelRatio(Math.min((window.devicePixelRatio || 1) * fitZoom(), 2.5)));
  renderer.setSize(container.clientWidth, container.clientHeight);
  container.appendChild(renderer.domElement);

  const hemiLight = new THREE.HemisphereLight(0xffffff, 0xC7CFDA, 0.85);
  scene.add(hemiLight);
  const dirLight = new THREE.DirectionalLight(0xffffff, 0.9);
  dirLight.position.set(6, 10, 4);
  scene.add(dirLight);
  const fillLight = new THREE.DirectionalLight(0xffffff, 0.3);
  fillLight.position.set(-6, 4, -4);
  scene.add(fillLight);

  let gridHelper = null;
  const floor = new THREE.Mesh(new THREE.CircleGeometry(15,48), new THREE.MeshBasicMaterial({color:0xE9EDF3, transparent:true, opacity:0.6}));
  floor.rotation.x = -Math.PI/2; floor.position.y = -0.01; scene.add(floor);

  // Scene colours come from config/app-config.js (scene3d.light / .dark)
  // and are re-applied whenever the user switches theme.
  function applySceneTheme(){
    const c = Object.assign(
      { background:'#F3F5F9', gridMajor:'#C7CFDA', gridMinor:'#E2E7EE', floor:'#E9EDF3', groundLight:'#C7CFDA' },
      window.AppTheme ? window.AppTheme.scene3d() : {}
    );
    scene.background = new THREE.Color(c.background);
    scene.fog.color = new THREE.Color(c.background);
    hemiLight.groundColor = new THREE.Color(c.groundLight);
    floor.material.color = new THREE.Color(c.floor);
    if(gridHelper){ scene.remove(gridHelper); gridHelper.geometry.dispose(); gridHelper.material.dispose(); }
    gridHelper = new THREE.GridHelper(30, 30, new THREE.Color(c.gridMajor), new THREE.Color(c.gridMinor));
    scene.add(gridHelper);
  }
  applySceneTheme();
  if(window.AppTheme) window.AppTheme.onChange((theme, change) => { if(!change) applySceneTheme(); });

  let camInteractionMode = 'rotate';
  let is2D = false;
  let camTheta = 0.7, camPhi = 1.05, camDist = 9;
  let camTarget = new THREE.Vector3(0, 0.6, 0);
  function updateCamera(){
    camPhi = Math.max(typeof is2D !== 'undefined' && is2D ? 0.02 : 0.25, Math.min(1.5, camPhi));
    camDist = Math.max(3, Math.min(20, camDist));
    camera.position.set(
      camTarget.x + camDist*Math.sin(camPhi)*Math.sin(camTheta),
      camTarget.y + camDist*Math.cos(camPhi),
      camTarget.z + camDist*Math.sin(camPhi)*Math.cos(camTheta)
    );
    camera.lookAt(camTarget);
  }
  updateCamera();

  const resizeObserver = new ResizeObserver(() => {
    camera.aspect = container.clientWidth / container.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(container.clientWidth, container.clientHeight);
  });
  resizeObserver.observe(container);

  // ============================================================
  // Nodes (placed factory models)
  // ============================================================
  const nodes = []; // {id, type, name, wrapper (THREE.Group), labelEl}
  let sceneSite = null;      // plant whose machines are currently in the 3D scene
  let sceneLoadToken = 0;    // ignores a slow load if the user switched plant meanwhile
  let assetsReady = null;    // Promise: resolves once the factory models are loaded
  const relationships = []; // {id, fromId, toId, label, line, labelEl}
  let selected = null;
  let selectedPartKey = null; // set only when `selected` is a CNC node and a specific mesh/part was clicked
  let connectMode = false;
  let connectFrom = null;
  let connectFromPartKey = null;

  const connectBtn = document.getElementById('connectBtn');
  const connectHint = document.getElementById('connectHint');
  const relList = document.getElementById('relList');

  function refreshStats(){
    statSelected.textContent = selected ? selected.name : 'Select an asset';
    emptyState.classList.toggle('hidden', nodes.length > 0);
    try {
      // currentActivePlant is declared further down; skip during start-up.
      const treeCount = document.getElementById('treeCount-' + currentActivePlant);
      if (treeCount && sceneSite === currentActivePlant) treeCount.textContent = nodes.length + (nodes.length === 1 ? ' machine' : ' machines');
    } catch (e) { /* not ready yet */ }
  }

  function renderRelList(){
    relList.innerHTML = '';
    if(!relationships.length){
      relList.innerHTML = '<div class="rel-empty">No relationships yet</div>';
      return;
    }
    relationships.forEach(r=>{
      const row = document.createElement('div');
      row.className = 'rel-item';
      const from = nodes.find(n=>n.id===r.fromId);
      const to = nodes.find(n=>n.id===r.toId);
      const fromText = (from?from.name:'?') + (from && r.fromPartKey ? ' ('+partDisplayName(from, r.fromPartKey)+')' : '');
      const toText = (to?to.name:'?') + (to && to.type && r.toPartKey ? ' ('+partDisplayName(to, r.toPartKey)+')' : '');
      const text = fromText + ' → ' + toText + (r.label ? '  ('+r.label+')' : '');
      row.innerHTML = '<span class="rel-label" title="'+text+'">'+text+'</span><button class="rel-remove" title="Remove">×</button>';
      row.querySelector('.rel-remove').addEventListener('click', ()=>{
        if(!isSignedIn()){ requireSignIn(); return; }
        removeRelationship(r);
      });
      relList.appendChild(row);
    });
  }

  function partDisplayName(node, partKey){
    if(!partKey) return null;
    const cached = partsListCache[node.id] || partsListCache[node.type];
    const p = cached && cached.byKey[partKey];
    return p ? p.partName : partKey;
  }

  function setConnectFrom(node, partKey){
    if(connectFrom && connectFrom.labelEl) connectFrom.labelEl.classList.remove('connect-pending');
    connectFrom = node;
    connectFromPartKey = partKey || null;
    if(connectFrom && connectFrom.labelEl) connectFrom.labelEl.classList.add('connect-pending');
    const fromLabel = connectFrom ? (connectFrom.name + (connectFromPartKey ? ' — '+partDisplayName(connectFrom, connectFromPartKey) : '')) : null;
    connectHint.textContent = connectFrom
      ? ('Selected "'+fromLabel+'" — now click a model (or one of the CNC\'s parts) to link it to…')
      : 'Click the first model (or a CNC part), then the second…';
  }

  function setConnectMode(on){
    connectMode = on;
    connectBtn.classList.toggle('active', on);
    connectHint.classList.toggle('hidden', !on);
    setConnectFrom(null);
  }

  connectBtn.addEventListener('click', ()=>{
    if(!isSignedIn()){ requireSignIn(); return; }
    setConnectMode(!connectMode);
  });

  // Resolves the world-space point a relationship endpoint should draw
  // from/to — the specific part's mesh centre when a partKey is given
  // (CNC-to-CNC-part links), otherwise the node's own centre, same as
  // before part-level relationships existed.
  const __relPt = new THREE.Vector3();
  function relEndpointPos(node, partKey, out){
    const pStr = String(partKey);
    const mesh = partKey && node.partMeshes && (node.partMeshes[pStr] || node.partMeshes[partKey] || (node.partMeshesByIndex && (node.partMeshesByIndex[pStr] || node.partMeshesByIndex[partKey])));
    if(mesh){
      const box = new THREE.Box3().setFromObject(mesh);
      if(!box.isEmpty()){
        box.getCenter(out);
        return out;
      }
      mesh.getWorldPosition(out);
      return out;
    }
    return out.copy(node.wrapper.position);
  }

  async function createRelationship(fromNode, toNode, label, opts){
    opts = opts || {};
    label = label || '';
    const fromPartKey = opts.fromPartKey || null;
    const toPartKey = opts.toPartKey || null;
    let id = opts.id;
    if(id == null){
      try{
        const saved = await apiCreateRelationship(fromNode.id, toNode.id, label, fromPartKey, toPartKey);
        id = saved.id;
      }catch(e){
        console.error('Could not save relationship:', e);
        return null;
      }
    }

    const fromPos = relEndpointPos(fromNode, fromPartKey, new THREE.Vector3());
    const toPos = relEndpointPos(toNode, toPartKey, new THREE.Vector3());
    const geometry = new THREE.BufferGeometry().setFromPoints([fromPos, toPos]);
    const material = new THREE.LineBasicMaterial({color:0x0891B2, transparent:true, opacity:0.75});
    const line = new THREE.Line(geometry, material);
    scene.add(line);

    const fromLabel = fromPartKey ? partDisplayName(fromNode, fromPartKey) : null;
    const toLabel = toPartKey ? partDisplayName(toNode, toPartKey) : null;
    const tagText = label || (fromLabel || toLabel ? [fromLabel, toLabel].filter(Boolean).join(' → ') : 'linked');

    const labelEl = document.createElement('div');
    labelEl.className = 'rel-label-tag';
    labelEl.textContent = tagText;
    labelLayer.appendChild(labelEl);

    const rel = {id, fromId: fromNode.id, toId: toNode.id, label, fromPartKey, toPartKey, line, labelEl};
    relationships.push(rel);
    refreshStats();
    renderRelList();
    return rel;
  }

  function removeRelationship(rel){
    scene.remove(rel.line);
    rel.line.geometry.dispose();
    rel.line.material.dispose();
    rel.labelEl.remove();
    const i = relationships.indexOf(rel);
    if(i>=0) relationships.splice(i,1);
    refreshStats();
    renderRelList();
    apiDeleteRelationship(rel.id);
  }

  async function spawnNode(assetId, x, z, opts){
    opts = opts || {};
    const tpl = FACTORY_TEMPLATES[assetId];
    const asset = ASSET_LIST.find(a=>a.id===assetId);
    if(!asset) return null;
    if(!tpl){
      if(!opts.skipPersist){
        pendingPlacements[assetId] = pendingPlacements[assetId] || [];
        pendingPlacements[assetId].push({x, z});
        loadingOverlay.style.display = 'flex';
        setTimeout(()=>{ if(!Object.values(pendingPlacements).some(q=>q.length)) loadingOverlay.style.display = 'none'; }, 4000);
      }
      return null;
    }
    let name = opts.name;
    if(!name){
      counters[assetId] = (counters[assetId]||0) + 1;
      name = asset.name + '-' + String(counters[assetId]).padStart(2,'0');
    }

    let id = opts.id;
    if(id == null){
      try{
        const saved = await apiCreateNode(assetId, name, x, z);
        id = saved.id;
      }catch(e){
        console.error('Could not save model placement:', e);
        return null;
      }
    }

    const wrapper = tpl.wrapper.clone(true);
    const nodeScale = (typeof opts.scale === 'number' && opts.scale > 0) ? opts.scale : 1;
    const nodeRotY = (typeof opts.rY === 'number') ? opts.rY : 0;
    wrapper.position.set(x, tpl.halfHeight * nodeScale, z);
    wrapper.rotation.y = nodeRotY;
    wrapper.scale.setScalar(nodeScale);
    scene.add(wrapper);

    const labelEl = document.createElement('div');
    labelEl.className = 'node-label';
    labelEl.textContent = name;
    labelLayer.appendChild(labelEl);

    // baseHalfHeight is the model's intrinsic half-height at scale 1 (from
    // the normalized template); `scale` is the per-node user-adjustable
    // multiplier on top of that — see setNodeScale() for how the two
    // combine to keep the model resting on the floor at any size.
    const node = {id, type: assetId, name, wrapper, labelEl, baseHalfHeight: tpl.halfHeight, scale: nodeScale, rY: nodeRotY};

    // Index every mesh in this instance by its glTF node name so a click
    // on a specific part (via raycasting, see hitTestDetailed) can be
    // matched back to its part_key without re-traversing on every click.
    node.partMeshes = {};
    node.partMeshesByIndex = {};
    let meshIdx = 0;
    wrapper.traverse(o=>{ 
      if(o.isMesh) {
        node.partMeshes[o.name] = o; 
        node.partMeshesByIndex[String(meshIdx)] = o;
        o.userData.meshIndex = String(meshIdx);
        meshIdx++;
      }
    });

    // the machine's name tag selects it too (easier than hitting the 3D model)
    labelEl.addEventListener('click', e=>{ e.stopPropagation(); if(!connectMode && selected !== node) selectNode(node, null); });
    nodes.push(node);
    refreshStats();
    return node;
  }

  function persistNodePosition(node){
    apiMoveNode(node.id, node.wrapper.position.x, node.wrapper.position.z);
  }

  function removeNode(node){
    // A node can't be removed while relationships still point at it —
    // clean those up first (both in-memory and, via cascade, server-side).
    [...relationships].forEach(r=>{
      if(r.fromId === node.id || r.toId === node.id) removeRelationship(r);
    });
    scene.remove(node.wrapper);
    node.labelEl.remove();
    const i = nodes.indexOf(node);
    if(i>=0) nodes.splice(i,1);
    if(selected === node){ selected = null; selectedPartKey = null; }
    if(connectFrom === node) setConnectFrom(null);
    refreshStats();
    apiDeleteNode(node.id);
  }

  // `mesh` is the exact THREE.Mesh that was clicked (from raycasting) —
  // for a CNC Machine node this identifies which of its 14 parts was hit,
  // so a second click on a different part of the SAME machine switches
  // the sensor panel to that part instead of deselecting. Any other asset
  // type ignores `mesh` and behaves exactly as before (whole-node select).
  function selectNode(node, mesh){
    let partKey = null;
    if(node && partsCapable[node.type]) {
      if (mesh) {
        if (node.type === 'arm' || node.type === 'indmill') partKey = mesh.userData.meshIndex != null ? String(mesh.userData.meshIndex) : null;
        else partKey = mesh.name;
      }
      if (!partKey) {
        const cached = partsListCache[node.id] || partsListCache[node.type];
        if (cached && cached.list && cached.list.length) {
          partKey = String(cached.list[0].partKey);
        } else if (node.type === 'arm' || node.type === 'indmill') {
          partKey = '0';
        } else if (node.type === 'cnc') {
          partKey = 'Object_4';
        }
      }
    }
    if(node && partKey != null){
      const cached = partsListCache[node.id];
      if(cached && cached.list.length && !cached.byKey[partKey]) partKey = String(cached.list[0].partKey);
    }
    const isSameSelection = selected === node && selectedPartKey === partKey;
    if(selected && selected.labelEl) selected.labelEl.classList.remove('selected');
    if(!node || isSameSelection){
      selected = null; selectedPartKey = null; selectedPartSensor = null;
      document.getElementById('nodeToolbar').classList.add('hidden');
    } else {
      selected = node; selectedPartKey = partKey;
      node.labelEl.classList.add('selected');
      refreshNodeToolbar(node);
      document.getElementById('nodeToolbar').classList.remove('hidden');
    }
    refreshStats();
    showDetailsFor(selected);
    refreshAssetDetailPanel(selected);
  }

  clearBtn.addEventListener('click', ()=>{
    if(!isAdmin()){ requireSignIn(); alert('Clearing the shared scene requires an admin account.'); return; }
    const plantName = (plantConfig[currentActivePlant] || {}).name || 'this plant';
    if(!confirm('Remove every machine from ' + plantName + '? Other plants are not affected.')) return;
    [...relationships].forEach(removeRelationship);
    [...nodes].forEach(removeNode);
    apiClearState();
  });

  window.addEventListener('keydown', e=>{
    if((e.key === 'Delete' || e.key === 'Backspace') && selected){
      const target = document.activeElement;
      if(target && (target.tagName==='INPUT' || target.tagName==='TEXTAREA')) return;
      if(!isSignedIn()){ requireSignIn(); return; }
      removeNode(selected);
    }
  });

  // ============================================================
  // Orbit + drag-to-reposition + click-select
  // ============================================================
  const raycaster = new THREE.Raycaster();
  const dragPlane = new THREE.Plane(new THREE.Vector3(0,1,0), 0);
  const dragPoint = new THREE.Vector3();
  let dragging=false, moved=false, startX=0, startY=0, dragNode=null, downX=0, downY=0, downAt=0;
  const CLICK_SLOP = 6;        // px a press may move and still count as a click (not a drag)
  // A machine is SELECTED only by clicking its name tag. Pressing on the machine itself and
  // dragging moves it; dragging anywhere else turns (or pans) the view.

  function ndcFromEvent(e){
    const rect = renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX-rect.left)/rect.width)*2-1, -((e.clientY-rect.top)/rect.height)*2+1);
  }
  // Returns {node, mesh} for whatever was actually under the cursor, or
  // null. `mesh` is the specific THREE.Mesh hit — for the CNC Machine
  // that's one of its 14 named parts; for every other asset (a single
  // mesh each) it's just that model's one mesh.
  function hitTestDetailed(clientX, clientY){
    raycaster.setFromCamera(ndcFromEvent({clientX,clientY}), camera);
    const meshes = [];
    nodes.forEach(n=> n.wrapper.traverse(o=>{ if(o.isMesh){ o.userData.__nodeRef = n; meshes.push(o); } }));
    const hits = raycaster.intersectObjects(meshes, false);
    if(hits.length) return {node: hits[0].object.userData.__nodeRef, mesh: hits[0].object};
    // nothing solid under the cursor (gaps, thin frames): the nearest machine whose outline it crosses
    let best = null, bestD = Infinity;
    const box = new THREE.Box3(), at = new THREE.Vector3();
    nodes.forEach(n=>{
      box.setFromObject(n.wrapper);
      if(box.isEmpty()) return;
      box.expandByScalar(0.08);
      if(raycaster.ray.intersectBox(box, at)){
        const d = at.distanceTo(raycaster.ray.origin);
        if(d < bestD){ bestD = d; best = n; }
      }
    });
    return best ? {node: best, mesh: null} : null;
  }
  function hitTestNode(clientX, clientY){
    const hit = hitTestDetailed(clientX, clientY);
    return hit ? hit.node : null;
  }
  // only a machine actually under the cursor (no "nearest outline"): what can be dragged
  function hitTestSolid(clientX, clientY){
    raycaster.setFromCamera(ndcFromEvent({clientX,clientY}), camera);
    const meshes = [];
    nodes.forEach(n=> n.wrapper.traverse(o=>{ if(o.isMesh){ o.userData.__nodeRef = n; meshes.push(o); } }));
    const hits = raycaster.intersectObjects(meshes, false);
    return hits.length ? hits[0].object.userData.__nodeRef : null;
  }

  renderer.domElement.addEventListener('pointerdown', e=>{
    dragging=true; moved=false; startX=downX=e.clientX; startY=downY=e.clientY; downAt=Date.now();
    dragNode = (isSignedIn() && !connectMode) ? hitTestSolid(e.clientX, e.clientY) : null;
    if(dragNode){
      dragPlane.constant = -dragNode.wrapper.position.y;
    }
  });
  window.addEventListener('pointermove', e=>{
    if(!dragging) return;
    const dx=e.clientX-startX, dy=e.clientY-startY;
    if(!moved && Math.abs(e.clientX-downX) <= CLICK_SLOP && Math.abs(e.clientY-downY) <= CLICK_SLOP) return;
    if(!moved){
      moved = true;
      if(dragNode) renderer.domElement.classList.add('dragging-node');
    }
    if(dragNode){
      raycaster.setFromCamera(ndcFromEvent(e), camera);
      if(raycaster.ray.intersectPlane(dragPlane, dragPoint)){
        dragNode.wrapper.position.x = dragPoint.x;
        dragNode.wrapper.position.z = dragPoint.z;
      }
    } else {
      if(camInteractionMode === 'pan'){
        const right = new THREE.Vector3(1,0,0).applyQuaternion(camera.quaternion);
        const up = new THREE.Vector3(0,1,0).applyQuaternion(camera.quaternion);
        const panSpeed = camDist * 0.0015;
        camTarget.addScaledVector(right, -dx * panSpeed);
        camTarget.addScaledVector(up, dy * panSpeed);
        updateCamera();
      } else {
        if(!is2D){ camTheta -= dx*0.006; camPhi -= dy*0.005; updateCamera(); }
      }
    }
    startX=e.clientX; startY=e.clientY;
  });
  window.addEventListener('pointerup', e=>{
    if(dragging && !moved){
      const hit = hitTestDetailed(e.clientX, e.clientY);
      const n = hit ? hit.node : null;
      let partKey = null;
      if(n && partsCapable[n.type] && hit.mesh) {
        if (n.type === 'arm' || n.type === 'indmill') partKey = hit.mesh.userData.meshIndex;
        else partKey = hit.mesh.name;
      }
      if(connectMode){
        if(n){
          if(!connectFrom) setConnectFrom(n, partKey);
          else if(connectFrom === n && connectFromPartKey === partKey) setConnectFrom(null);
          else {
            const label = window.prompt('Label this relationship (optional):', 'feeds into') || '';
            createRelationship(connectFrom, n, label.trim(), {fromPartKey: connectFromPartKey, toPartKey: partKey});
            setConnectMode(false);
          }
        }
      } else if(!n && e.target === renderer.domElement){
        selectNode(null, null);          // a click on the empty floor closes the card
      }
      // a click on a machine itself does not select it: its name tag does
    } else if(dragging && moved && dragNode){
      persistNodePosition(dragNode);
    }
    dragging=false; dragNode=null;
    renderer.domElement.classList.remove('dragging-node');
  });

  // ============================================================
  // Per-component resize ("zoom" a single placed model in place) —
  // independent of the whole-scene camera zoom below. A node's visible
  // size is baseHalfHeight (fixed, from the normalized template) times
  // its own adjustable `scale` (1 = normal). Changing scale re-derives
  // wrapper.position.y too, so the model always stays resting on the
  // floor instead of sinking in or floating as it grows/shrinks.
  // ============================================================
  const SCALE_MIN = 0.4, SCALE_MAX = 3;
  const scalePersistTimers = {};
  const rotPersistTimers = {};
  function scheduleScalePersist(node){
    clearTimeout(scalePersistTimers[node.id]);
    scalePersistTimers[node.id] = setTimeout(()=> apiScaleNode(node.id, node.scale), 350);
  }
  function scheduleRotPersist(node){
    clearTimeout(rotPersistTimers[node.id]);
    rotPersistTimers[node.id] = setTimeout(()=> apiRotateNode(node.id, node.rY), 350);
  }
  function setNodeRotation(node, angle){
    node.rY = angle;
    node.wrapper.rotation.y = node.rY;
    scheduleRotPersist(node);
  }
  function setNodeScale(node, newScale, opts){
    newScale = Math.max(SCALE_MIN, Math.min(SCALE_MAX, newScale));
    if(Math.abs(newScale - node.scale) < 0.0005) return;
    node.scale = newScale;
    node.wrapper.scale.setScalar(newScale);
    node.wrapper.position.y = node.baseHalfHeight * newScale;
    if(!opts || !opts.skipPersist) scheduleScalePersist(node);
    const pctEl = detailsBody.querySelector('#sizePct');
    if(selected === node && pctEl) pctEl.textContent = Math.round(node.scale*100)+'%';
  }

  renderer.domElement.addEventListener('wheel', e=>{
    e.preventDefault();
    // Scrolling while the cursor is over the currently SELECTED component
    // resizes just that component in place; scrolling anywhere else zooms
    // the whole-scene camera as before. Resizing requires sign-in, same as
    // drag/connect.
    const hoverNode = (isSignedIn() && selected) ? hitTestNode(e.clientX, e.clientY) : null;
    if(hoverNode && hoverNode === selected){
      const factor = Math.exp(-e.deltaY * 0.0015);
      setNodeScale(selected, selected.scale * factor);
    } else {
      camDist += e.deltaY*0.01;
      updateCamera();
    }
  }, {passive:false});

  // ============================================================
  // Drag & drop placement from the palette
  // ============================================================
  container.addEventListener('dragover', e=>{
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  container.addEventListener('drop', e=>{
    e.preventDefault();
    const assetId = e.dataTransfer.getData('text/plain');
    if(!assetId) return;
    if(!isSignedIn()){ requireSignIn(); return; }
    raycaster.setFromCamera(ndcFromEvent(e), camera);
    const groundPlane = new THREE.Plane(new THREE.Vector3(0,1,0), 0);
    const pt = new THREE.Vector3();
    if(raycaster.ray.intersectPlane(groundPlane, pt)){
      spawnNode(assetId, pt.x, pt.z);
    }
  });

  // ============================================================
  // Render loop + label billboarding
  // ============================================================
  const tmpV = new THREE.Vector3();
  const tmpV2 = new THREE.Vector3();
  const tmpMid = new THREE.Vector3();
  function updateLabels(){
    nodes.forEach(n=>{
      tmpV.copy(n.wrapper.position);
      tmpV.y += n.baseHalfHeight * n.scale + 0.35;
      tmpV.project(camera);
      const x = (tmpV.x*0.5+0.5)*container.clientWidth;
      const y = (-tmpV.y*0.5+0.5)*container.clientHeight;
      const visible = tmpV.z < 1;
      n.labelEl.style.display = visible ? 'block' : 'none';
      n.labelEl.style.left = x+'px';
      n.labelEl.style.top = y+'px';
    });

    relationships.forEach(r=>{
      const from = nodes.find(n=>n.id===r.fromId);
      const to = nodes.find(n=>n.id===r.toId);
      if(!from || !to) return;
      const fromPos = relEndpointPos(from, r.fromPartKey, __relPt);
      const posAttr = r.line.geometry.attributes.position;
      posAttr.setXYZ(0, fromPos.x, fromPos.y, fromPos.z);
      const toPos = relEndpointPos(to, r.toPartKey, tmpV2);
      posAttr.setXYZ(1, toPos.x, toPos.y, toPos.z);
      posAttr.needsUpdate = true;
      r.line.geometry.computeBoundingSphere();

      tmpMid.copy(fromPos).add(toPos).multiplyScalar(0.5);
      tmpMid.project(camera);
      const x = (tmpMid.x*0.5+0.5)*container.clientWidth;
      const y = (-tmpMid.y*0.5+0.5)*container.clientHeight;
      const visible = tmpMid.z < 1;
      r.labelEl.style.display = visible ? 'block' : 'none';
      r.labelEl.style.left = x+'px';
      r.labelEl.style.top = y+'px';
    });

    if(selected && selectedPartKey && !partFloatingCard.classList.contains('hidden')){
      const pos = partMeshOf(selected, selectedPartKey) ? relEndpointPos(selected, selectedPartKey, tmpV)
        : (()=>{ const b = new THREE.Box3().setFromObject(selected.wrapper); b.getCenter(tmpV); tmpV.y = b.max.y; return tmpV; })();
      pos.project(camera);
      const x = (pos.x*0.5+0.5)*container.clientWidth;
      const y = (-pos.y*0.5+0.5)*container.clientHeight;
      const visible = pos.z < 1;
      partFloatingCard.style.display = visible ? 'flex' : 'none';
      // keep the whole pop-up inside the 3D view (it is drawn above the point, centred)
      const cw = partFloatingCard.offsetWidth, ch = partFloatingCard.offsetHeight;
      const cx = Math.min(Math.max(x, cw/2 + 8), container.clientWidth - cw/2 - 8);
      const cy = Math.min(Math.max(y, ch + 30), container.clientHeight - 8);
      partFloatingCard.classList.toggle('pfc-detached', cx !== x || cy !== y);
      partFloatingCard.style.left = cx+'px';
      partFloatingCard.style.top = cy+'px';
    }
  }

  function tick(){
    requestAnimationFrame(tick);
    updateLabels();
    renderer.render(scene, camera);
  }
  tick();


  // ---- Per-plant scenes ---------------------------------------------------

  /** Removes every machine and link from the 3D view only (nothing is deleted on the server). */
  function unloadScene(){
    relationships.splice(0).forEach(rel=>{
      scene.remove(rel.line);
      rel.line.geometry.dispose();
      rel.line.material.dispose();
      rel.labelEl.remove();
    });
    nodes.splice(0).forEach(node=>{
      scene.remove(node.wrapper);
      node.labelEl.remove();
    });
    Object.keys(counters).forEach(k=>{ delete counters[k]; });
    selected = null; selectedPartKey = null; selectedPartSensor = null;
    if(connectFrom) setConnectFrom(null);
    document.getElementById('nodeToolbar').classList.add('hidden');
    refreshStats();
    renderRelList();
    showDetailsFor(null);
    refreshAssetDetailPanel(null);
  }

  /** Shows the given plant's machines in the 3D scene (no-op if already shown). */
  async function loadSceneForPlant(plantKey){
    if(sceneSite === plantKey) return;
    sceneSite = plantKey;
    unloadScene();
    if(assetsReady) await assetsReady.catch(()=>{}); // don't load before the models exist
    await hydrateFromServer();
  }
  window.loadSceneForPlant = loadSceneForPlant;

  async function hydrateFromServer(){
    const token = ++sceneLoadToken;
    sceneSite = currentActivePlant || 'alpha';
    try{
      const state = await apiGetState(); // {nodes, relationships} for the open plant
      if(token !== sceneLoadToken) return; // the user switched plant while this was loading
      unloadScene(); // never stack a second copy on top of an earlier load

      // Keep the "-01/-02" naming sequence continuing correctly per asset type.
      state.nodes.forEach(n=>{
        const m = /-(\d+)$/.exec(n.name);
        if(m){
          const num = parseInt(m[1], 10);
          if(!counters[n.type] || counters[n.type] < num) counters[n.type] = num;
        }
      });

      for(const n of state.nodes){
        if(!FACTORY_TEMPLATES[n.type]){
          console.warn('Skipping restored node — asset failed to load:', n.type, n.name);
          continue;
        }
        if(token !== sceneLoadToken) return;
        const node = await spawnNode(n.type, n.x, n.z, {id: n.id, name: n.name, scale: n.scale, rY: n.rY});
        if(token !== sceneLoadToken){
          // A newer load started while this model was loading: drop it locally.
          if(node){ scene.remove(node.wrapper); node.labelEl.remove(); const i = nodes.indexOf(node); if(i>=0) nodes.splice(i,1); }
          return;
        }
        if(node) restoreSensorTint(node);
      }

      for(const r of state.relationships){
        const from = nodes.find(n=>n.id===r.fromId);
        const to = nodes.find(n=>n.id===r.toId);
        if(token !== sceneLoadToken) return;
        if(!from || !to){
          console.warn('Skipping restored relationship — node missing:', r);
          continue;
        }
        await createRelationship(from, to, r.label, {id: r.id, fromPartKey: r.fromPartKey, toPartKey: r.toPartKey});
      }

      const footStorage = document.getElementById('footStorage');
      if (footStorage) footStorage.textContent = 'Connected';
    }catch(e){
      console.warn('Could not load scene from server:', e);
      const footStorage = document.getElementById('footStorage');
      if (footStorage) footStorage.textContent = 'Offline';
    }
  }

  // ============================================================
  // Sensor status colouring — tints a placed model red/yellow/green
  // based on where its current reading falls relative to its
  // asset-type's thresholds. wrapper.clone(true) (used in spawnNode)
  // clones the object hierarchy but NOT materials — every instance of
  // the same asset type shares material objects by reference — so we
  // clone each node's materials the first time it needs a tint, keeping
  // one node's colour from bleeding into every other instance of that
  // machine.
  // ============================================================
  const STATUS_COLOR = {green:0x22C55E, yellow:0xF59E0B, red:0xEF4444};

  function statusForValue(value, cfg){
    if(value == null || !cfg) return null;
    if(value >= cfg.yellowMax) return 'red';
    if(value >= cfg.greenMax) return 'yellow';
    return 'green';
  }

  function ensureIndependentMaterials(node){
    if(node.__matsCloned) return;
    node.wrapper.traverse(o=>{
      if(o.isMesh && o.material){
        o.material = Array.isArray(o.material) ? o.material.map(m=>m.clone()) : o.material.clone();
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach(m => {
          if ('color' in m) {
            m._origColor = m.color.getHex();
            if(m._origColor === 0xffffff) {
              m.color.setHex(0xaaaaaa);
              m._origColor = 0xaaaaaa;
            }
          }
        });
      }
    });
    node.__matsCloned = true;
  }

  function applyStatusTint(node, status){
    // Any parts-capable type (its parts each carry their own independent
    // sensor) has no single whole-model status. Guard here too (not just
    // at the caller) so a whole-machine tint can never slip through.
    if(partsCapable[node.type]) return;
    paintWholeModel(node, status);
  }
  function partMeshOf(node, key){
    const k = String(key);
    return node.partMeshes && (node.partMeshes[k] || (node.partMeshesByIndex && node.partMeshesByIndex[k]));
  }
  // Machines whose sensors are not on separate parts of the 3D model (the two
  // milling machines): the whole machine shows its worst sensor's colour.
  const STATUS_RANK = {green: 1, yellow: 2, red: 3};
  function wholeMachineTint(node, byKey, readings){
    if(!node.wrapper) return;
    const loose = readings.filter(r=> byKey[r.partKey] && byKey[r.partKey].sensorId != null && !partMeshOf(node, r.partKey));
    if(!loose.length) return;
    let worst = null;
    loose.forEach(r=>{ const st = statusForValue(r.value, byKey[r.partKey]); if(st && (!worst || STATUS_RANK[st] > STATUS_RANK[worst])) worst = st; });
    if(node.__wholeStatus === worst) return;
    node.__wholeStatus = worst;
    paintWholeModel(node, worst);
  }
  function paintWholeModel(node, status){
    ensureIndependentMaterials(node);
    node.wrapper.traverse(o=>{
      if(!o.isMesh || !o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach(m=>{
        if('emissive' in m){
          if(!status){ m.emissive.setHex(0x000000); m.emissiveIntensity = 0; }
          else { m.emissive.setHex(STATUS_COLOR[status]); m.emissiveIntensity = 0.55; }
        }
        if('color' in m){
          if(!status){ m.color.setHex(m._origColor !== undefined ? m._origColor : 0xffffff); }
          else { m.color.setHex(STATUS_COLOR[status]); }
        }
      });
    });
    node.status = status;
  }

  // Same idea as applyStatusTint, but tints only ONE part's mesh — used
  // for the CNC Machine, whose 14 parts each carry their own independent
  // sensor + status colour rather than sharing one whole-model tint.
  function applyPartStatusTint(node, partKey, status){
    ensureIndependentMaterials(node);
    const pStr = String(partKey);
    const mesh = node.partMeshes && (node.partMeshes[pStr] || node.partMeshes[partKey] || (node.partMeshesByIndex && (node.partMeshesByIndex[pStr] || node.partMeshesByIndex[partKey])));
    if(!mesh || !mesh.material) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    mats.forEach(m=>{
      if('emissive' in m){
        if(!status){ m.emissive.setHex(0x000000); m.emissiveIntensity = 0; }
        else { m.emissive.setHex(STATUS_COLOR[status]); m.emissiveIntensity = 0.85; }
      }
      if('color' in m){
        if(!status){ m.color.setHex(m._origColor !== undefined ? m._origColor : 0xffffff); }
        else { m.color.setHex(STATUS_COLOR[status]); }
      }
      m.needsUpdate = true;
    });
    node.partStatus = node.partStatus || {};
    node.partStatus[partKey] = status;
    node.partStatus[pStr] = status;
  }

  // ============================================================
  // Part highlight — distinct from the red/yellow/green sensor-status
  // tint above. Used by the "Configure sensors" modal (see below) so
  // clicking a part in that list's flat config table visually points to
  // where that part actually is on every placed CNC Machine, the same
  // way clicking a part in the 3D scene would. Purely visual — doesn't
  // touch partStatus, and is restored back to that part's real status
  // colour (or none) the moment it's cleared.
  // ============================================================
  const HIGHLIGHT_HEX = 0x2563EB; // --blue
  let highlightedPartKey = null;
  let highlightedNodeId = null; // which node highlightedPartKey belongs to

  function applyPartHighlightColor(node, partKey){
    ensureIndependentMaterials(node);
    const pStr = String(partKey);
    const mesh = node.partMeshes && (node.partMeshes[pStr] || node.partMeshes[partKey] || (node.partMeshesByIndex && (node.partMeshesByIndex[pStr] || node.partMeshesByIndex[partKey])));
    if(!mesh || !mesh.material) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    mats.forEach(m=>{
      if('emissive' in m){
        m.emissive.setHex(HIGHLIGHT_HEX);
        m.emissiveIntensity = 0.95;
      }
      if('color' in m){
        m.color.setHex(HIGHLIGHT_HEX);
      }
      m.needsUpdate = true;
    });
  }

  function clearPartHighlight(){
    if(!highlightedPartKey) return;
    const key = highlightedPartKey, nodeId = highlightedNodeId;
    highlightedPartKey = null; highlightedNodeId = null;
    const n = nodes.find(x=>x.id===nodeId);
    if(n){
      const status = (n.partStatus && (n.partStatus[key] || n.partStatus[String(key)])) || null;
      applyPartStatusTint(n, key, status);
    }
  }

  function setPartHighlight(partKey, nodeId){
    if(highlightedPartKey === partKey && highlightedNodeId === nodeId){ clearPartHighlight(); return; }
    clearPartHighlight();
    highlightedPartKey = String(partKey);
    highlightedNodeId = nodeId;
    const n = nodes.find(x=>x.id===nodeId);
    if(n){
      applyPartHighlightColor(n, partKey);
      selectedPartKey = String(partKey);
      if(typeof refreshSelectedPartSensor === 'function') refreshSelectedPartSensor(n);
    }
  }

  // Re-applies red/yellow/green tint on page load for a node that already
  // had a saved reading, so a refresh doesn't lose the visual status.
  // Parts-capable nodes skip this — their parts are tinted individually,
  // moments later, by the first tick of pollLivePartReadings instead.
  async function restoreSensorTint(node){
    if(partsCapable[node.type]) return;
    try{
      const [cfg, reading] = await Promise.all([apiGetSensorConfig(node.type), apiGetSensorReading(node.id)]);
      if(!reading) return;
      node.__lastReadingUpdatedAt = reading.updatedAt;
      applyStatusTint(node, statusForValue(reading.value, cfg || defaultSensorConfig(node.type)));
    }catch(e){ /* non-critical — leave untinted */ }
  }

  // ============================================================
  // Sensor status resolution — whole-model sensor_config cache stays as
  // before (unaffected: normal assets still use one baked-in sensor per
  // type). Per-PART sensors (CNC) no longer carry a baked-in definition;
  // getCachedPartsList caches the /api/parts/list/:type response, which
  // joins each part to whichever sensor (if any) is currently MATCHED to
  // it — sensorId is null for an unmatched part, and unmatched parts are
  // simply left untinted (no green/yellow/red — there's no sensor to
  // read). Matching happens in the Configure modal (see further down).
  // ============================================================
  function defaultSensorConfig(assetType){
    return {assetType, sensorName:'Sensor value', unit:'', greenMax:70, yellowMax:90, simMin:0, simMax:120};
  }

  // Thresholds rarely change but get read on every poll tick — cache per
  // asset type instead of re-fetching for every placed node every 4s.
  const sensorConfigCache = {};
  async function getCachedSensorConfig(assetType){
    if(sensorConfigCache[assetType]) return sensorConfigCache[assetType];
    const cfg = (await apiGetSensorConfig(assetType)) || defaultSensorConfig(assetType);
    sensorConfigCache[assetType] = cfg;
    return cfg;
  }

  // Same caching idea for the per-PART parts list — keyed per asset type
  // (cnc/mill/arm/factory today; any other type just gets an empty list).
  // Cached as {list, byKey} so both the poll loop and the Configure modal
  // can grab either the raw array (to render the matching UI) or an O(1)
  // partKey lookup (to resolve tint colour) without re-fetching.
  const partsListCache = {}; // nodeId -> {list, byKey}
  async function getCachedPartsList(node){
    const assetType = node.type;
    if(partsListCache[node.id]) return partsListCache[node.id];
    const list = await apiGetPartsList(node.id, assetType);
    const byKey = {};
    list.forEach(p=> byKey[p.partKey] = p);
    const entry = {list, byKey};
    partsListCache[node.id] = entry;
    return entry;
  }
  function invalidatePartsList(nodeId){ delete partsListCache[nodeId]; }

  // ============================================================
  // Live-poll loop — picks up readings pushed from outside the browser
  // (SensorSim, or a bridge translating MQTT/Modbus/OPC UA/TCP into the
  // ingest endpoint) and keeps every placed model's colour in sync
  // without needing a click. One bulk request per tick regardless of how
  // many models are placed. Parts-capable nodes are handled separately
  // below (part-level, not whole-node).
  // ============================================================
  async function pollLiveReadings(){
    if(!nodes.length) return;
    let readings;
    try{ readings = await apiGetAllReadings(); }catch(e){ return; }
    const byNode = {};
    readings.forEach(r=> byNode[r.nodeId] = r);
    for(const node of nodes){
      if(partsCapable[node.type]) continue;
      const r = byNode[node.id];
      if(!r || node.__lastReadingUpdatedAt === r.updatedAt) continue;
      node.__lastReadingUpdatedAt = r.updatedAt;
      const cfg = await getCachedSensorConfig(node.type);
      applyStatusTint(node, statusForValue(r.value, cfg));
    }
  }
  setInterval(pollLiveReadings, 4000);

  // ============================================================
  // Live-poll loop for every parts-capable node's PARTS — the whole
  // point of the built-in simulator (server.js tickPartSimulator): any
  // placed node whose type has parts (cnc/mill/arm/factory, and any
  // future type seeded the same way) keeps its matched-sensor parts
  // changing colour on their own, live, with zero clicks. Parts with no
  // matched sensor simply stay untinted. One request per placed
  // parts-capable node per tick (fine at showroom scale). If the part is
  // the one currently highlighted (via the Configure modal or an
  // in-scene click), the highlight colour is re-applied on top so the
  // live tint never overrides it.
  // ============================================================
  async function pollLivePartReadings(){
    const capableNodes = nodes.filter(n=>partsCapable[n.type]);
    if(!capableNodes.length) return;
    for(const node of capableNodes){
      const {byKey} = await getCachedPartsList(node);
      let readings;
      try{ readings = await apiGetPartReadings(node.id); }catch(e){ continue; }
      if(selected === node){ selectedReadings = readings; if(!partFloatingCard.classList.contains('hidden')) renderPfcList(); }
      wholeMachineTint(node, byKey, readings);
      node.__lastPartReadingUpdatedAt = node.__lastPartReadingUpdatedAt || {};
      for(const r of readings){
        if(node.__lastPartReadingUpdatedAt[r.partKey] === r.updatedAt) continue;
        node.__lastPartReadingUpdatedAt[r.partKey] = r.updatedAt;
        const cfg = byKey[r.partKey];
        const status = (cfg && cfg.sensorId != null) ? statusForValue(r.value, cfg) : null;
        applyPartStatusTint(node, r.partKey, status);
        if(highlightedPartKey === r.partKey && highlightedNodeId === node.id) applyPartHighlightColor(node, r.partKey);
        // Keep the details panel's live reading in sync if this exact
        // part, on this exact node, is the one currently shown.
        if(selected === node && selectedPartKey === r.partKey && selectedPartSensor){
          selectedPartSensor.reading = r;
          const valEl = detailsBody.querySelector('.part-sensor-value');
          if(valEl && cfg){
            const valueText = (Math.round(r.value*100)/100) + (cfg.unit ? ' '+cfg.unit : '');
            const statusLabel = status ? status.charAt(0).toUpperCase()+status.slice(1) : '—';
            valEl.dataset.status = status || '';
            valEl.innerHTML = escapeHtml(valueText) + ' <span class="status-pill status-'+(status||'none')+'">'+statusLabel+'</span>';
          }
          updatePartFloatingCardUI();
        }
      }
    }
  }
  setInterval(pollLivePartReadings, 3000);

  // ============================================================
  // Component Details panel — the "in-depth tab" for a selected model.
  // Shows a read-only spec sheet by default; admins get an Edit toggle
  // that turns it into a form and PUTs changes back to the server.
  // ============================================================
  const detailsCard = document.getElementById('detailsCard');
  const detailsBody = document.getElementById('detailsBody');
  const editDetailsBtn = document.getElementById('editDetailsBtn');
  let detailsEditing = false;
  let detailsDraft = null; // {manufacturer, modelNumber, category, description, specs:[], manualUrl, imageUrl}

  function assetMetaFor(type){
    return ASSET_LIST.find(a=>a.id===type) || null;
  }

  // Size row in the details panel — a non-scroll way to resize the
  // selected component (mirrors the scroll-to-resize gesture in the 3D
  // view above, useful on touchpads/mobile or just for precision). Signed
  // out visitors get a read-only percentage instead of live buttons.
  function sizeControlsHtml(node){
    const pct = Math.round((node.scale||1)*100);
    if(!isSignedIn()){
      return '<span class="mono">'+pct+'%</span>';
    }
    const resetBtn = Math.abs((node.scale||1)-1) > 0.01 ? '<button type="button" class="size-btn size-reset" data-action="reset">Reset</button>' : '';
    return '<span class="size-controls" id="sizeControls">'
      + '<button type="button" class="size-btn" data-action="dec" title="Shrink">−</button>'
      + '<span class="size-pct mono" id="sizePct">'+pct+'%</span>'
      + '<button type="button" class="size-btn" data-action="inc" title="Enlarge">+</button>'
      + resetBtn
      + '</span>';
  }

  function rotControlsHtml(node){
    const angle = Math.round(((node.rY||0) * 180) / Math.PI);
    if(!isSignedIn()){
      return '<span class="mono">'+angle+'°</span>';
    }
    const resetBtn = Math.abs(node.rY||0) > 0.01 ? '<button type="button" class="size-btn size-reset" data-action="reset">Reset</button>' : '';
    return '<span class="size-controls" id="rotControls">'
      + '<button type="button" class="size-btn" data-action="dec" title="Rotate -15°">↺</button>'
      + '<span class="size-pct mono" id="rotPct">'+angle+'°</span>'
      + '<button type="button" class="size-btn" data-action="inc" title="Rotate +15°">↻</button>'
      + resetBtn
      + '</span>';
  }

  function refreshNodeToolbar(node){
    if(!node) return;
    const ntSize = document.getElementById('ntSize');
    const ntRot = document.getElementById('ntRot');
    if(ntSize) ntSize.innerHTML = sizeControlsHtml(node);
    if(ntRot) ntRot.innerHTML = rotControlsHtml(node);
    
    // Wire size
    if(ntSize){
      ntSize.querySelectorAll('.size-btn').forEach(btn=>{
        btn.addEventListener('click', ()=>{
          const action = btn.dataset.action;
          let s = node.scale || 1;
          if(action==='inc') s *= 1.15;
          else if(action==='dec') s *= 0.87;
          else if(action==='reset') s = 1;
          setNodeScale(node, s);
          if(selected === node) refreshNodeToolbar(node);
        });
      });
    }

    // Wire rotation
    if(ntRot){
      ntRot.querySelectorAll('.size-btn').forEach(btn=>{
        btn.addEventListener('click', ()=>{
          const action = btn.dataset.action;
          let r = node.rY || 0;
          if(action==='inc') r -= (15 * Math.PI / 180);
          else if(action==='dec') r += (15 * Math.PI / 180);
          else if(action==='reset') r = 0;
          setNodeRotation(node, r);
          if(selected === node) refreshNodeToolbar(node);
        });
      });
    }
  }

  function renderDetailsRead(node, details){
    const asset = assetMetaFor(node.type);
    const rows = [];
    rows.push('<div class="detail-row"><span class="d-label">Name</span><div class="d-value">'+escapeHtml(node.name)+'</div></div>');
    rows.push('<div class="detail-row"><span class="d-label">Component type</span><div class="d-value">'+escapeHtml(asset?asset.name:node.type)+(asset&&asset.custom?' <span style="color:var(--violet)">(custom upload)</span>':'')+'</div></div>');
    rows.push('<div class="detail-row"><span class="d-label">Position</span><div class="d-value mono">x '+node.wrapper.position.x.toFixed(2)+'  ·  z '+node.wrapper.position.z.toFixed(2)+'</div></div>');

    if(partsCapable[node.type]){
      rows.push(partSensorBlockHtml(node, selectedPartKey));
    }

    if(details && (details.manufacturer || details.modelNumber || details.category || details.description || (details.specs&&details.specs.length) || details.manualUrl || details.imageUrl)){
      if(details.imageUrl) rows.push('<img class="detail-thumb" src="'+escapeAttr(details.imageUrl)+'" alt="">');
      if(details.manufacturer) rows.push('<div class="detail-row"><span class="d-label">Manufacturer</span><div class="d-value">'+escapeHtml(details.manufacturer)+'</div></div>');
      if(details.modelNumber) rows.push('<div class="detail-row"><span class="d-label">Model number</span><div class="d-value mono">'+escapeHtml(details.modelNumber)+'</div></div>');
      if(details.category) rows.push('<div class="detail-row"><span class="d-label">Category</span><div class="d-value">'+escapeHtml(details.category)+'</div></div>');
      if(details.description) rows.push('<div class="detail-row"><span class="d-label">Description</span><div class="d-value">'+escapeHtml(details.description)+'</div></div>');
      if(details.specs && details.specs.length){
        const specRows = details.specs.map(s=>'<tr><td>'+escapeHtml(s.label)+'</td><td>'+escapeHtml(s.value||'')+'</td></tr>').join('');
        rows.push('<div class="detail-row"><span class="d-label">Specifications</span><table class="specs-table">'+specRows+'</table></div>');
      }
      if(details.manualUrl) rows.push('<div class="detail-row"><span class="d-label">Manual</span><div class="d-value"><a href="'+escapeAttr(details.manualUrl)+'" target="_blank" rel="noopener">Open documentation ↗</a></div></div>');
    } else {
      rows.push('<div class="details-empty">No spec sheet yet for this component.'+(isAdmin()?' Click "Edit" to add manufacturer info, specs, and a manual link.':'')+'</div>');
    }
    detailsBody.innerHTML = rows.join('');
  }

  function specRowHtml(label, value){
    return '<div class="spec-edit-row">'
      + '<input class="field-input spec-label" placeholder="Label (e.g. Spindle Speed)" value="'+escapeAttr(label||'')+'">'
      + '<input class="field-input spec-value" placeholder="Value (e.g. 8100 RPM)" value="'+escapeAttr(value||'')+'">'
      + '<button type="button" class="spec-remove" title="Remove">×</button>'
      + '</div>';
  }

  function renderDetailsEdit(node, details){
    const d = details || {manufacturer:'',modelNumber:'',category:'',description:'',specs:[],manualUrl:'',imageUrl:''};
    let html = ''
      + '<label class="field-label">Manufacturer</label><input class="field-input" id="dManufacturer" value="'+escapeAttr(d.manufacturer)+'">'
      + '<label class="field-label">Model number</label><input class="field-input" id="dModelNumber" value="'+escapeAttr(d.modelNumber)+'">'
      + '<label class="field-label">Category</label><input class="field-input" id="dCategory" value="'+escapeAttr(d.category)+'" placeholder="e.g. CNC Milling">'
      + '<label class="field-label">Description</label><input class="field-input" id="dDescription" value="'+escapeAttr(d.description)+'">'
      + '<label class="field-label">Image URL</label><input class="field-input" id="dImageUrl" value="'+escapeAttr(d.imageUrl)+'" placeholder="https://…">'
      + '<label class="field-label">Manual / documentation URL</label><input class="field-input" id="dManualUrl" value="'+escapeAttr(d.manualUrl)+'" placeholder="https://…">'
      + '<label class="field-label" style="margin-top:8px;">Specifications</label>'
      + '<div id="specEditRows">' + (d.specs&&d.specs.length ? d.specs.map(s=>specRowHtml(s.label,s.value)).join('') : specRowHtml('','')) + '</div>'
      + '<button type="button" id="addSpecRowBtn">+ Add spec row</button>'
      + '<div class="details-actions"><button type="button" id="saveDetailsBtn" class="primary-btn">Save</button><button type="button" id="cancelDetailsBtn" class="secondary-btn">Cancel</button></div>'
      + '<div class="modal-error" id="detailsSaveError"></div>';
    detailsBody.innerHTML = html;

    document.getElementById('addSpecRowBtn').addEventListener('click', ()=>{
      document.getElementById('specEditRows').insertAdjacentHTML('beforeend', specRowHtml('',''));
      wireSpecRemoveButtons();
    });
    wireSpecRemoveButtons();

    document.getElementById('cancelDetailsBtn').addEventListener('click', ()=>{
      detailsEditing = false;
      showDetailsFor(node);
    });
    document.getElementById('saveDetailsBtn').addEventListener('click', async ()=>{
      const specs = [...document.querySelectorAll('#specEditRows .spec-edit-row')].map(row=>({
        label: row.querySelector('.spec-label').value.trim(),
        value: row.querySelector('.spec-value').value.trim(),
      })).filter(s=>s.label);
      const payload = {
        manufacturer: document.getElementById('dManufacturer').value.trim(),
        modelNumber: document.getElementById('dModelNumber').value.trim(),
        category: document.getElementById('dCategory').value.trim(),
        description: document.getElementById('dDescription').value.trim(),
        imageUrl: document.getElementById('dImageUrl').value.trim(),
        manualUrl: document.getElementById('dManualUrl').value.trim(),
        specs,
      };
      try{
        await apiSaveDetails(node.type, payload);
        detailsEditing = false;
        showDetailsFor(node);
      }catch(e){
        document.getElementById('detailsSaveError').textContent = e.message;
      }
    });
  }

  function wireSpecRemoveButtons(){
    document.querySelectorAll('#specEditRows .spec-remove').forEach(btn=>{
      btn.onclick = ()=>{
        const rows = document.querySelectorAll('#specEditRows .spec-edit-row');
        if(rows.length <= 1){ btn.closest('.spec-edit-row').querySelectorAll('input').forEach(i=>i.value=''); return; }
        btn.closest('.spec-edit-row').remove();
      };
    });
  }

  async function showDetailsFor(node){
    detailsEditing = false;
    if(!node){
      // nothing selected: keep the panel, with a hint on how to pick a machine
      detailsCard.classList.remove('hidden');
      detailsBody.innerHTML = '<div class="details-empty adc-empty">Click a machine\'s <b>name tag</b> in the 3D view to see its details, live sensors and events.</div>';
      editDetailsBtn.classList.add('hidden');
      hidePartFloatingCard();
      return;
    }
    detailsCard.classList.remove('hidden');
    editDetailsBtn.classList.toggle('hidden', !isAdmin());
    detailsBody.innerHTML = '<div class="details-empty">Loading…</div>';
    let details = null;
    try{ details = await apiGetDetails(node.type); }catch(e){ /* ignore, show empty state */ }
    if(partsCapable[node.type]) await refreshSelectedPartSensor(node);
    if(!selected || selected.id !== node.id) return; // selection changed while awaiting
    renderDetailsRead(node, details);

    editDetailsBtn.onclick = ()=>{
      detailsEditing = !detailsEditing;
      if(detailsEditing) renderDetailsEdit(node, details);
      else renderDetailsRead(node, details);
    };
  }

  // Pulls the matched-sensor definition + latest reading for whichever
  // part is currently selected (selectedPartKey) on a parts-capable node,
  // so the details panel can show "Spindle Temperature: 62.4 °C (yellow)"
  // instead of just the generic spec sheet. Cached on the node so
  // pollLivePartReadings can cheaply refresh the on-screen number without
  // a re-fetch.
  let selectedPartSensor = null; // {part, reading} | null

  function hidePartFloatingCard(){
    partFloatingCard.classList.add('hidden');
  }

  function updatePartFloatingCardUI(){
    if(!selected || !selectedPartKey || !selectedPartSensor || !selectedPartSensor.part){
      hidePartFloatingCard();
      return;
    }
    const info = selectedPartSensor;
    const cfg = info.part;
    const r = info.reading;
    
    pfcMachineName.textContent = selected.name;
    pfcSensorName.textContent = (cfg.sensorId != null) ? (cfg.partName ? cfg.partName + ' · ' : '') + sensorOptionLabel(cfg) : (cfg.partName || selectedPartKey) + ' · no sensor';
    renderPfcList();
    
    if(cfg.sensorId != null && r != null){
      const val = Math.round(r.value * 100) / 100;
      pfcValue.textContent = val;
      pfcUnit.textContent = cfg.unit || '';
      
      const sMin = cfg.simMin || 0;
      const sMax = cfg.simMax || 100;
      let pct = (val - sMin) / (sMax - sMin);
      pct = Math.max(0, Math.min(1, pct));
      
      const status = statusForValue(val, cfg);
      const colorMap = { green: 'var(--emerald)', yellow: 'var(--amber)', red: 'var(--rose)' };
      pfcNeedle.style.color = colorMap[status] || 'var(--slate-700)';
      
      const gMax = cfg.greenMax || 0;
      const yMax = cfg.yellowMax || 0;
      const gPct = Math.max(0, Math.min(1, (gMax - sMin) / (sMax - sMin)));
      const yPct = Math.max(0, Math.min(1, (yMax - sMin) / (sMax - sMin)));
      
      const gaugeBg = document.querySelector('.pfc-gauge-bg');
      if(gaugeBg){
        gaugeBg.style.setProperty('--g-pct', gPct);
        gaugeBg.style.setProperty('--y-pct', yPct);
      }
      pfcNeedle.style.setProperty('--val-pct', pct);
    } else {
      pfcValue.textContent = '—';
      pfcUnit.textContent = '';
      pfcNeedle.style.setProperty('--val-pct', 0.5);
      pfcNeedle.style.color = 'var(--slate-300)';
    }
    partFloatingCard.classList.remove('hidden');
  }

  // All sensors of the selected machine with their live values (the list in the pop-up)
  let selectedParts = [];      // parts list of the selected machine
  let selectedReadings = [];   // its latest readings
  function renderPfcList(){
    if(!selected) return;
    const byPart = {};
    selectedReadings.forEach(r=> byPart[r.partKey] = r);
    const rows = selectedParts.filter(p=>p.sensorId != null).map(p=>{
      const r = byPart[p.partKey];
      const v = r ? Math.round(r.value*100)/100 : null;
      const st = v != null ? statusForValue(v, p) : null;
      return '<div class="pfc-row'+(p.partKey===selectedPartKey?' on':'')+'" role="listitem" data-part="'+escapeAttr(p.partKey)+'" title="'+escapeAttr(p.partName)+'">'
        + '<i class="pfc-dot" data-status="'+(st||'')+'"></i>'
        + '<span class="pfc-row-name">'+escapeHtml(p.sensorName)+'</span>'
        + '<span class="pfc-row-val">'+(v != null ? escapeHtml(v + (p.unit ? ' '+p.unit : '')) : '—')+'</span></div>';
    });
    pfcList.innerHTML = rows.length ? rows.join('') : '<div class="pfc-empty">No sensors on this machine yet — use Configure.</div>';
  }
  // Shows one sensor (part) of the selected machine without deselecting it
  function selectPart(node, partKey){
    if(!node || selected !== node) return;
    selectedPartKey = String(partKey);
    showDetailsFor(selected);
    refreshAssetDetailPanel(selected);
  }

  async function refreshSelectedPartSensor(node){
    selectedPartSensor = null;
    if(!selectedPartKey) return;
    try{
      const [{list, byKey}, readings] = await Promise.all([getCachedPartsList(node), apiGetPartReadings(node.id)]);
      selectedParts = list; selectedReadings = readings;
      if(!byKey[selectedPartKey] && list.length) selectedPartKey = String(list[0].partKey);
      const part = byKey[selectedPartKey];
      const reading = readings.find(r=>r.partKey === selectedPartKey) || null;
      selectedPartSensor = {part, reading};
      updatePartFloatingCardUI();
    }catch(e){ /* leave null — shows "no data" state */ hidePartFloatingCard(); }
  }

  function partSensorBlockHtml(node, partKey){
    if(!partKey) return '<div class="detail-row"><div class="details-empty">Click a specific part on the model to see its sensor.</div></div>';
    const info = selectedPartSensor;
    const part = info && info.part;
    const partName = (part && part.partName) || partKey;
    if(!part || part.sensorId == null){
      return '<div class="detail-row"><span class="d-label">Part</span><div class="d-value">'+escapeHtml(partName)+'</div></div>'
        + '<div class="detail-row"><div class="details-empty">No sensor matched to this part yet.</div></div>';
    }
    const reading = info.reading;
    const value = reading ? reading.value : null;
    const status = statusForValue(value, part);
    const statusLabel = status ? status.charAt(0).toUpperCase()+status.slice(1) : '—';
    const valueText = value != null ? (Math.round(value*100)/100) + (part.unit ? ' '+part.unit : '') : 'No reading yet';
    return '<div class="detail-row"><span class="d-label">Part</span><div class="d-value">'+escapeHtml(partName)+'</div></div>'
      + '<div class="detail-row"><span class="d-label">Sensor</span><div class="d-value">'+escapeHtml(part.sensorName)+'</div></div>'
      + '<div class="detail-row"><span class="d-label">Reading</span><div class="d-value mono part-sensor-value" data-status="'+(status||'')+'">'+escapeHtml(valueText)+' <span class="status-pill status-'+(status||'none')+'">'+statusLabel+'</span></div></div>';
  }

  function escapeHtml(s){
    return String(s==null?'':s).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
  function escapeAttr(s){ return escapeHtml(s); }

  // ============================================================
  // ============================================================
  // "Configure sensors" modal — opened from each palette item's gear
  // icon (see addFactoryPaletteItem above). Shows every sensor parameter
  // that asset type exposes. For the CNC Machine specifically that's a
  // table of its 14 parts, not one whole-model sensor: clicking a part
  // row highlights that part (blue) on every placed CNC Machine in the
  // scene via setPartHighlight, mirroring an in-scene click; admins get
  // a ✎ to expand that row into an inline threshold-edit form.
  // ============================================================
  const configureModalOverlay = document.getElementById('configureModalOverlay');
  const configureModalClose = document.getElementById('configureModalClose');
  const configureModalTitle = document.getElementById('configureModalTitle');
  // ============================================================
  // Right-panel "asset detail" tabs — Sensors/Thresholds/Events for
  // whichever node is currently selected. Sensors = match parts to
  // catalog sensors (or show the live reading for simple assets).
  // Thresholds = the sensor catalog itself, with the colour cutoffs
  // (or the single editable form for simple assets). Reuses the same
  // API helpers as the palette's Configure modal, just painted here.
  // ============================================================
  const adcTabsEl = document.getElementById('adcTabs');
  const adcStatusPill = document.getElementById('adcStatusPill');
  const adcSensorsBody = document.getElementById('adcSensorsBody');
  const adcThresholdsBody = document.getElementById('adcThresholdsBody');
  let activeAdcTab = 'info';

  adcTabsEl.querySelectorAll('.adc-tab').forEach(btn=>{
    btn.addEventListener('click', ()=>{
      activeAdcTab = btn.dataset.tab;
      adcTabsEl.querySelectorAll('.adc-tab').forEach(b=> b.classList.toggle('active', b===btn));
      document.querySelectorAll('.adc-panel').forEach(p=> p.classList.toggle('hidden', p.dataset.tabPanel !== activeAdcTab));
      if(selected) renderAdcTab(selected, activeAdcTab);
    });
  });

  // Configure: the sensors of this machine type (names, units, limits; add / remove)
  pfcBtnConfig.addEventListener('click', () => {
    if(!selected) return;
    const asset = ASSET_LIST.find(a=>a.id===selected.type) || {id: selected.type, name: selected.type};
    openConfigureModal({id: asset.id, name: asset.name});
  });
  // a sensor in the machine's list: show that one (gauge, side panel, highlight)
  pfcList.addEventListener('click', e=>{
    const row = e.target.closest('[data-part]');
    if(!row || !selected) return;
    selectPart(selected, row.dataset.part);
  });

  async function refreshAssetDetailPanel(node){
    if(!node){
      adcStatusPill.textContent = '—';
      adcStatusPill.className = 'status-pill status-none';
      const empty = '<div class="details-empty adc-empty">Click a machine\'s <b>name tag</b> in the 3D view to see its details, live sensors and events.</div>';
      adcSensorsBody.innerHTML = empty;
      adcThresholdsBody.innerHTML = empty;
      detailsBody.innerHTML = empty;
      const ev = document.getElementById('adcEventsBody'); if(ev) ev.innerHTML = empty;
      return;
    }
    refreshAdcStatus(node);
    renderAdcTab(node, activeAdcTab);
  }

  async function refreshAdcStatus(node){
    adcStatusPill.textContent = '…';
    adcStatusPill.className = 'status-pill status-none';
    try{
      const alerts = await apiJson('/alerts?status=active&severity=critical');
      if(!selected || selected.id !== node.id) return;
      const hit = alerts.find(a=>a.nodeId===node.id);
      if(hit){ adcStatusPill.textContent = 'Maintenance'; adcStatusPill.className = 'status-pill status-red'; }
      else { adcStatusPill.textContent = 'Online'; adcStatusPill.className = 'status-pill status-green'; }
    }catch(e){
      if(!selected || selected.id !== node.id) return;
      adcStatusPill.textContent = 'Online'; adcStatusPill.className = 'status-pill status-green';
    }
  }

  function renderAdcTab(node, tab){
    if(tab === 'sensors') renderAdcSensorsTab(node);
    else if(tab === 'thresholds') renderAdcThresholdsTab(node);
    else if(tab === 'events') renderAdcEventsTab(node);
    
    // Toggle Data Source block visibility (only show on Thresholds tab)
    const dsBlock = document.getElementById('adcDataSourceBlock');
    if (dsBlock) dsBlock.classList.toggle('hidden', tab !== 'thresholds');
  }

  async function renderAdcEventsTab(node) {
    const body = document.getElementById('adcEventsBody');
    body.innerHTML = '<div class="details-empty">Loading events…</div>';
    try {
      const events = await apiJson('/events/' + node.id);
      if(!selected || selected.id !== node.id || activeAdcTab !== 'events') return;
      if (!events || events.length === 0) {
        body.innerHTML = '<div class="details-empty">No recent events.</div>';
        return;
      }
      let html = '';
      events.forEach(e => {
        let color = e.severity === 'critical' ? 'var(--rose)' : (e.severity === 'warning' ? 'var(--amber)' : 'var(--slate-500)');
        html += `
          <div class="event-item">
            <div class="event-time">${new Date(e.createdAt).toLocaleString()}</div>
            <div class="event-msg" style="color:${color}">${escapeHtml(e.message)}</div>
            <div class="event-meta">Value: ${e.value} (Threshold: ${e.threshold})</div>
          </div>
        `;
      });
      body.innerHTML = html;
    } catch (err) {
      body.innerHTML = '<div class="details-empty" style="color:var(--rose)">Failed to load events.</div>';
    }
  }

  async function renderAdcSensorsTab(node){
    const asset = assetMetaFor(node.type);
    if(!asset){ adcSensorsBody.innerHTML = '<div class="details-empty">Unknown asset.</div>'; return; }
    adcSensorsBody.innerHTML = '<div class="details-empty">Loading…</div>';
    if(partsCapable[node.type]){
      let parts, sensors;
      try{
        [parts, sensors] = await Promise.all([apiGetPartsList(node.id, asset.id), apiGetSensorCatalog(asset.id)]);
      }catch(e){ adcSensorsBody.innerHTML = '<div class="details-empty">Could not load parts.</div>'; return; }
      if(!selected || selected.id !== node.id || activeAdcTab !== 'sensors') return;
      const byKey = {}; parts.forEach(p=> byKey[p.partKey] = p);
      partsListCache[node.id] = {list: parts, byKey};
      paintAdcPartsList(node, asset, parts, sensors);
    } else {
      let cfg, reading = null;
      try{ cfg = (await apiGetSensorConfig(asset.id)) || defaultSensorConfig(asset.id); }
      catch(e){ cfg = defaultSensorConfig(asset.id); }
      try{ reading = await apiJson('/sensors/reading/'+node.id); }catch(e){}
      if(!selected || selected.id !== node.id || activeAdcTab !== 'sensors') return;
      adcSensorsBody.innerHTML = '<div class="cfg-row"><div class="cfg-row-main">'
        + '<div class="cfg-row-title">'+escapeHtml(cfg.sensorName)+'</div>'
        + '<div class="cfg-row-sub">'+(reading!=null ? 'Current: '+reading.value+' '+escapeHtml(cfg.unit) : 'No reading yet')+'</div>'
        + '</div></div>';
    }
  }

  function paintAdcPartsList(node, asset, parts, sensors){
    let html = configSteps(2)
      + '<div class="cfg-hint">Pick, for each part, the sensor that measures it. Click a part name to light it up in the 3D view. New sensors are added on the <b>Sensors</b> tab.</div>';
    html += '<div class="cfg-section-title">Parts <span class="cfg-count">'+parts.length+'</span></div>';
    if(!parts.length){
      html += '<div class="details-empty">No parts defined yet for '+escapeHtml(asset.name)+'.</div>';
    } else {
      html += '<div class="cfg-table">';
      const usedSensorIds = new Set(parts.filter(pp=>pp.sensorId!=null).map(pp=>pp.sensorId));
      parts.forEach(p=>{
        const availableSensors = sensors.filter(s=> s.id === p.sensorId || !usedSensorIds.has(s.id));
        const options = ['<option value="">— Unassigned —</option>']
          .concat(availableSensors.map(s=>'<option value="'+s.id+'"'+(p.sensorId===s.id?' selected':'')+'>'+escapeHtml(sensorOptionLabel(s))+'</option>'))
          .join('');
        const matchedClass = p.sensorId != null ? 'matched' : 'unmatched';
        html += '<div class="cfg-part-row '+matchedClass+(highlightedPartKey===p.partKey?' active':'')+'" data-part-key="'+escapeAttr(p.partKey)+'">'
          + '<div class="cfg-part-main">'
          + '<span class="cfg-part-name">'+escapeHtml(p.partName)+'</span>'
          + (isAdmin()
              ? '<select class="cfg-match-select '+matchedClass+'" data-part-key="'+escapeAttr(p.partKey)+'">'+options+'</select>'
              : '<span class="cfg-part-sensor">'+(p.sensorId!=null ? escapeHtml(sensorOptionLabel(p)) : '<em>Unassigned</em>')+'</span>')
          + '</div></div>';
      });
      html += '</div>';
    }
    html += '<div class="modal-error" id="adcSensorsError"></div>';
    adcSensorsBody.innerHTML = html;

    adcSensorsBody.querySelectorAll('.cfg-part-row').forEach(row=>{
      row.addEventListener('click', e=>{
        if(e.target.closest('select')) return;
        setPartHighlight(row.dataset.partKey, node.id);
        adcSensorsBody.querySelectorAll('.cfg-part-row').forEach(r=>{
          r.classList.toggle('active', r.dataset.partKey === highlightedPartKey && highlightedNodeId === node.id);
        });
      });
    });
    adcSensorsBody.querySelectorAll('.cfg-match-select').forEach(sel=>{
      sel.addEventListener('click', e=> e.stopPropagation());
      sel.addEventListener('change', async ()=>{
        const partKey = sel.dataset.partKey;
        const sensorId = sel.value ? Number(sel.value) : null;
        sel.disabled = true;
        try{
          await apiMatchPartSensor(node.id, asset.id, partKey, sensorId);
          invalidatePartsList(node.id);
          renderAdcSensorsTab(node);
        }catch(e){
          renderAdcSensorsTab(node);
          setTimeout(()=>{ const err = document.getElementById('adcSensorsError'); if(err) err.textContent = e.message; }, 0);
        }
      });
    });
  }

  async function renderAdcThresholdsTab(node){
    const asset = assetMetaFor(node.type);
    if(!asset){ adcThresholdsBody.innerHTML = '<div class="details-empty">Unknown asset.</div>'; return; }
    adcThresholdsBody.innerHTML = '<div class="details-empty">Loading…</div>';
    if(partsCapable[node.type]){
      let parts, sensors;
      try{
        [parts, sensors] = await Promise.all([apiGetPartsList(node.id, asset.id), apiGetSensorCatalog(asset.id)]);
      }catch(e){ adcThresholdsBody.innerHTML = '<div class="details-empty">Could not load sensor catalog.</div>'; return; }
      if(!selected || selected.id !== node.id || activeAdcTab !== 'thresholds') return;
      paintAdcSensorCatalog(node, asset, parts, sensors);
    } else {
      let cfg;
      try{ cfg = (await apiGetSensorConfig(asset.id)) || defaultSensorConfig(asset.id); }
      catch(e){ cfg = defaultSensorConfig(asset.id); }
      if(!selected || selected.id !== node.id || activeAdcTab !== 'thresholds') return;
      paintAdcThresholdForm(node, asset, cfg);
    }
  }

  function paintAdcSensorCatalog(node, asset, parts, sensors){
    let html = configSteps(1) + '<div class="cfg-section-title">Sensor catalog <span class="cfg-count">'+sensors.length+'</span></div>';
    if(isAdmin()) html += '<button type="button" id="adcAddSensorBtn" class="cfg-add-sensor-btn">+ Add sensor</button>';
    if(!sensors.length){
      html += '<div class="details-empty">No sensors defined yet.'+(isAdmin() ? ' Click "+ Add sensor" to create one.' : '')+'</div>';
    } else {
      html += '<div class="cfg-table">';
      sensors.forEach(s=>{
        html += '<div class="cfg-sensor-row" data-sensor-id="'+s.id+'">'
          + '<div class="cfg-sensor-main">'
          + '<span class="cfg-sensor-name">'+escapeHtml(s.sensorName)+'</span>'
          + '<span class="cfg-sensor-meta">'+escapeHtml(s.unit||'—')+' · green &lt;'+s.greenMax+' · yellow &lt;'+s.yellowMax+'</span>'
          + '</div>'
          + (isAdmin()
              ? '<div class="cfg-sensor-actions"><button type="button" class="cfg-edit-btn" data-role="edit-sensor" title="Edit sensor">✎</button><button type="button" class="cfg-edit-btn" data-role="del-sensor" title="Delete sensor" style="color:var(--rose);">×</button></div>'
              : '')
          + '</div>';
      });
      html += '</div>';
    }
    html += '<div class="modal-error" id="adcThresholdsError"></div>';
    adcThresholdsBody.innerHTML = html;

    if(isAdmin()){
      const addBtn = document.getElementById('adcAddSensorBtn');
      if(addBtn) addBtn.addEventListener('click', ()=> paintAdcSensorForm(node, asset, parts, sensors, null));
      adcThresholdsBody.querySelectorAll('[data-role="edit-sensor"]').forEach(btn=>{
        btn.addEventListener('click', e=>{
          e.stopPropagation();
          const id = Number(btn.closest('.cfg-sensor-row').dataset.sensorId);
          const s = sensors.find(x=>x.id===id);
          if(s) paintAdcSensorForm(node, asset, parts, sensors, s);
        });
      });
      adcThresholdsBody.querySelectorAll('[data-role="del-sensor"]').forEach(btn=>{
        btn.addEventListener('click', async e=>{
          e.stopPropagation();
          const id = Number(btn.closest('.cfg-sensor-row').dataset.sensorId);
          const s = sensors.find(x=>x.id===id);
          if(!s) return;
          if(!confirm('Delete "'+s.sensorName+'"? Any part currently matched to it will become unassigned.')) return;
          try{
            await apiDeleteSensorCatalog(asset.id, id);
            invalidatePartsList(node.id);
            renderAdcThresholdsTab(node);
          }catch(e){
            const err = document.getElementById('adcThresholdsError');
            if(err) err.textContent = e.message;
          }
        });
      });
    }
  }

  function paintAdcSensorForm(node, asset, parts, sensors, existing){
    const s = existing || {sensorName:'', unit:'', greenMax:70, yellowMax:90, simMin:0, simMax:120};
    let html = '<div class="cfg-hint">'+(existing?'Editing sensor':'New sensor')+'</div>'
      + '<label class="field-label">Sensor name</label><input class="field-input" id="adcSFName" value="'+escapeAttr(s.sensorName)+'">'
      + '<label class="field-label">Unit</label><input class="field-input" id="adcSFUnit" value="'+escapeAttr(s.unit)+'" placeholder="e.g. °C, %, Nm">'
      + '<label class="field-label">Normal (green) up to</label><input class="field-input" id="adcSFGreenMax" type="number" step="0.1" value="'+s.greenMax+'">'
      + '<label class="field-label">Warning (yellow) up to — anything higher is critical (red)</label><input class="field-input" id="adcSFYellowMax" type="number" step="0.1" value="'+s.yellowMax+'">'
      + '<label class="field-label">Simulated value range (used when no real sensor is connected)</label>'
      + '<div style="display:flex;gap:8px;"><input class="field-input" id="adcSFSimMin" type="number" step="0.1" value="'+s.simMin+'" placeholder="min"><input class="field-input" id="adcSFSimMax" type="number" step="0.1" value="'+s.simMax+'" placeholder="max"></div>'
      + '<div class="details-actions"><button type="button" id="adcSFSaveBtn" class="primary-btn">Save</button><button type="button" id="adcSFCancelBtn" class="secondary-btn">Cancel</button></div>'
      + '<div class="modal-error" id="adcSFError"></div>';
    adcThresholdsBody.innerHTML = html;
    enhanceThresholdForm('adcSF');

    document.getElementById('adcSFCancelBtn').addEventListener('click', ()=> paintAdcSensorCatalog(node, asset, parts, sensors));
    document.getElementById('adcSFSaveBtn').addEventListener('click', async ()=>{
      const payload = {
        sensorName: document.getElementById('adcSFName').value.trim() || 'Sensor value',
        unit: document.getElementById('adcSFUnit').value.trim(),
        greenMax: parseFloat(document.getElementById('adcSFGreenMax').value),
        yellowMax: parseFloat(document.getElementById('adcSFYellowMax').value),
        simMin: parseFloat(document.getElementById('adcSFSimMin').value),
        simMax: parseFloat(document.getElementById('adcSFSimMax').value),
      };
      if(Number.isNaN(payload.greenMax) || Number.isNaN(payload.yellowMax) || payload.greenMax >= payload.yellowMax){
        document.getElementById('adcSFError').textContent = 'The normal limit must be a number below the warning limit.';
        return;
      }
      try{
        if(existing) await apiUpdateSensorCatalog(asset.id, existing.id, payload);
        else await apiCreateSensorCatalog(asset.id, payload);
        invalidatePartsList(node.id);
        renderAdcThresholdsTab(node);
      }catch(e){
        document.getElementById('adcSFError').textContent = e.message;
      }
    });
  }

  function paintAdcThresholdForm(node, asset, cfg){
    let html = ''
      + '<label class="field-label">Sensor name</label><input class="field-input" id="adcCfgSensorName" value="'+escapeAttr(cfg.sensorName)+'">'
      + '<label class="field-label">Unit</label><input class="field-input" id="adcCfgUnit" value="'+escapeAttr(cfg.unit)+'" placeholder="e.g. °C, %, Nm">'
      + '<label class="field-label">Normal (green) up to</label><input class="field-input" id="adcCfgGreenMax" type="number" step="0.1" value="'+cfg.greenMax+'">'
      + '<label class="field-label">Warning (yellow) up to — anything higher is critical (red)</label><input class="field-input" id="adcCfgYellowMax" type="number" step="0.1" value="'+cfg.yellowMax+'">'
      + '<label class="field-label">Simulated value range (used when no real sensor is connected)</label>'
      + '<div style="display:flex;gap:8px;"><input class="field-input" id="adcCfgSimMin" type="number" step="0.1" value="'+cfg.simMin+'" placeholder="min"><input class="field-input" id="adcCfgSimMax" type="number" step="0.1" value="'+cfg.simMax+'" placeholder="max"></div>'
      + (isAdmin() ? '<div class="details-actions"><button type="button" id="adcCfgSaveBtn" class="primary-btn">Save Changes</button></div>' : '')
      + '<div class="modal-error" id="adcCfgError"></div>';
    adcThresholdsBody.innerHTML = html;
    enhanceThresholdForm('adcCfg');
    if(!isAdmin()){
      adcThresholdsBody.querySelectorAll('input').forEach(i=> i.disabled = true);
      return;
    }
    document.getElementById('adcCfgSaveBtn').addEventListener('click', async ()=>{
      const payload = {
        sensorName: document.getElementById('adcCfgSensorName').value.trim() || 'Sensor value',
        unit: document.getElementById('adcCfgUnit').value.trim(),
        greenMax: parseFloat(document.getElementById('adcCfgGreenMax').value),
        yellowMax: parseFloat(document.getElementById('adcCfgYellowMax').value),
        simMin: parseFloat(document.getElementById('adcCfgSimMin').value),
        simMax: parseFloat(document.getElementById('adcCfgSimMax').value),
      };
      if(Number.isNaN(payload.greenMax) || Number.isNaN(payload.yellowMax) || payload.greenMax >= payload.yellowMax){
        document.getElementById('adcCfgError').textContent = 'The normal limit must be a number below the warning limit.';
        return;
      }
      const errEl = document.getElementById('adcCfgError');
      try{
        await apiSaveSensorConfig(asset.id, payload);
        delete sensorConfigCache[asset.id];
        errEl.style.color = 'var(--emerald)';
        errEl.textContent = 'Saved.';
        setTimeout(()=>{ if(errEl){ errEl.textContent=''; errEl.style.color=''; } }, 1500);
      }catch(e){
        errEl.style.color = '';
        errEl.textContent = e.message;
      }
    });
  }


  // ---- Configuration helpers: step guide + live colour-band preview ----
  // Step 1: define the sensors (name, unit, limits). Step 2: map each part of
  // a machine to the sensor that measures it. Step 3: watch it live.
  // (the "1 Sensors · 2 Parts · 3 Live" step bar is not shown any more: it looked clickable but was not)
  function configSteps(active){ return ''; }
  function enhanceThresholdForm(prefix){
    const g = document.getElementById(prefix+'GreenMax'), y = document.getElementById(prefix+'YellowMax');
    const lo = document.getElementById(prefix+'SimMin'), hi = document.getElementById(prefix+'SimMax');
    const unitEl = document.getElementById(prefix+'Unit');
    if(!g || !y || !lo || !hi) return;
    const band = document.createElement('div');
    band.className = 'cfg-band';
    band.innerHTML = '<div class="cfg-band-bar"><i class="g"></i><i class="y"></i><i class="r"></i></div><div class="cfg-band-text"></div>';
    y.insertAdjacentElement('afterend', band);
    const paint = ()=>{
      const gv = parseFloat(g.value), yv = parseFloat(y.value);
      let a = parseFloat(lo.value), b = parseFloat(hi.value);
      const u = unitEl ? (unitEl.value.trim() ? ' '+unitEl.value.trim() : '') : '';
      const text = band.querySelector('.cfg-band-text');
      const bad = Number.isNaN(gv) || Number.isNaN(yv) || gv >= yv;
      band.classList.toggle('bad', bad);
      if(bad){ text.textContent = 'The normal limit must be below the warning limit.'; return; }
      if(Number.isNaN(a) || Number.isNaN(b) || a >= b){ a = Math.min(0, gv); b = yv + (yv - gv); }
      const span = b - a, pct = v => Math.max(0, Math.min(100, (v - a) / span * 100));
      const [eg, ey, er] = band.querySelectorAll('i');
      eg.style.width = pct(gv)+'%'; ey.style.width = (pct(yv) - pct(gv))+'%'; er.style.width = (100 - pct(yv))+'%';
      text.innerHTML = '<b class="g">Normal</b> up to '+gv+u+' · <b class="y">Warning</b> '+gv+'–'+yv+u+' · <b class="r">Critical</b> above '+yv+u;
    };
    [g, y, lo, hi, unitEl].forEach(el=> el && el.addEventListener('input', paint));
    paint();
  }

  const configureModalBody = document.getElementById('configureModalBody');

  async function openConfigureModal(asset){
    configureModalOverlay.classList.remove('hidden');
    configureModalTitle.textContent = 'Configure — ' + asset.name;
    configureModalBody.innerHTML = '<div class="details-empty">Loading…</div>';
    let hasParts = partsCapable[asset.id];
    // NOTE: This helper lacks a specific nodeId to pass; simplified for palette access
    if(hasParts === undefined){
      try{ const list = await apiGetPartsList(0, asset.id); hasParts = list.length > 0; }
      catch(e){ hasParts = false; }
      partsCapable[asset.id] = hasParts;
    }
    if(configureModalOverlay.classList.contains('hidden')) return; // closed while awaiting
    if(hasParts) renderPartsConfigureBody(asset);
    else renderAssetConfigureBody(asset);
  }
  function closeConfigureModal(){
    configureModalOverlay.classList.add('hidden');
    clearPartHighlight();
  }
  configureModalClose.addEventListener('click', closeConfigureModal);
  configureModalOverlay.addEventListener('click', e=>{ if(e.target===configureModalOverlay) closeConfigureModal(); });

  // ---- Whole-model sensor assets (everything except the CNC Machine) ----
  async function renderAssetConfigureBody(asset){
    let cfg;
    try{ cfg = (await apiGetSensorConfig(asset.id)) || defaultSensorConfig(asset.id); }
    catch(e){ cfg = defaultSensorConfig(asset.id); }
    if(configureModalOverlay.classList.contains('hidden')) return; // closed while awaiting
    paintAssetConfigureRead(asset, cfg);
  }

  function paintAssetConfigureRead(asset, cfg){
    let html = '<div class="cfg-row">'
      + '<div class="cfg-row-main">'
      + '<div class="cfg-row-title">'+escapeHtml(cfg.sensorName)+'</div>'
      + '<div class="cfg-row-sub">Green below '+cfg.greenMax+' · Yellow below '+cfg.yellowMax+' · Red at '+cfg.yellowMax+'+ '+escapeHtml(cfg.unit)+'</div>'
      + '</div>'
      + (isAdmin() ? '<button type="button" class="cfg-edit-btn" title="Edit thresholds">✎</button>' : '')
      + '</div>';
    configureModalBody.innerHTML = html;
    const editBtn = configureModalBody.querySelector('.cfg-edit-btn');
    if(editBtn) editBtn.addEventListener('click', ()=> paintAssetConfigureEdit(asset, cfg));
  }

  function paintAssetConfigureEdit(asset, cfg){
    let html = ''
      + '<label class="field-label">Sensor name</label><input class="field-input" id="cfgSensorName" value="'+escapeAttr(cfg.sensorName)+'">'
      + '<label class="field-label">Unit</label><input class="field-input" id="cfgUnit" value="'+escapeAttr(cfg.unit)+'" placeholder="e.g. °C, %, Nm">'
      + '<label class="field-label">Normal (green) up to</label><input class="field-input" id="cfgGreenMax" type="number" step="0.1" value="'+cfg.greenMax+'">'
      + '<label class="field-label">Warning (yellow) up to — anything higher is critical (red)</label><input class="field-input" id="cfgYellowMax" type="number" step="0.1" value="'+cfg.yellowMax+'">'
      + '<label class="field-label">Simulated value range (used when no real sensor is connected)</label>'
      + '<div style="display:flex;gap:8px;"><input class="field-input" id="cfgSimMin" type="number" step="0.1" value="'+cfg.simMin+'" placeholder="min"><input class="field-input" id="cfgSimMax" type="number" step="0.1" value="'+cfg.simMax+'" placeholder="max"></div>'
      + '<div class="details-actions"><button type="button" id="cfgSaveBtn" class="primary-btn">Save</button><button type="button" id="cfgCancelBtn" class="secondary-btn">Cancel</button></div>'
      + '<div class="modal-error" id="cfgSaveError"></div>';
    configureModalBody.innerHTML = html;
    enhanceThresholdForm('cfg');

    document.getElementById('cfgCancelBtn').addEventListener('click', ()=> paintAssetConfigureRead(asset, cfg));
    document.getElementById('cfgSaveBtn').addEventListener('click', async ()=>{
      const payload = {
        sensorName: document.getElementById('cfgSensorName').value.trim() || 'Sensor value',
        unit: document.getElementById('cfgUnit').value.trim(),
        greenMax: parseFloat(document.getElementById('cfgGreenMax').value),
        yellowMax: parseFloat(document.getElementById('cfgYellowMax').value),
        simMin: parseFloat(document.getElementById('cfgSimMin').value),
        simMax: parseFloat(document.getElementById('cfgSimMax').value),
      };
      if(Number.isNaN(payload.greenMax) || Number.isNaN(payload.yellowMax) || payload.greenMax >= payload.yellowMax){
        document.getElementById('cfgSaveError').textContent = 'The normal limit must be a number below the warning limit.';
        return;
      }
      try{
        await apiSaveSensorConfig(asset.id, payload);
        delete sensorConfigCache[asset.id];
        paintAssetConfigureRead(asset, Object.assign({}, cfg, payload));
      }catch(e){
        document.getElementById('cfgSaveError').textContent = e.message;
      }
    });
  }

  // ---- Parts-capable components — match physical parts to catalog sensors ----
  // Two lists per asset type: the physical PARTS (fixed, seeded server-side
  // from the .glb's mesh names) and the SENSOR CATALOG (definitions an
  // admin can add/edit/delete). Which sensor reports on which part is
  // never assumed — each part row has a dropdown to pick a catalog sensor
  // (or "— Unassigned —"), and picking one immediately PUTs the match to
  // the server. Works for any type with parts (cnc/mill/arm/factory today).
  async function renderPartsConfigureBody(asset){
    let sensors;
    try{
      sensors = await apiGetSensorCatalog(asset.id);
    }catch(e){ sensors = []; }
    if(configureModalOverlay.classList.contains('hidden')) return; // closed while awaiting
    paintPartsConfigureBody(asset, sensors);
  }

  function sensorOptionLabel(s){
    return s.sensorName + (s.unit ? ' (' + s.unit + ')' : '');
  }

  async function refreshPartsConfigure(asset){
    const sensors = await apiGetSensorCatalog(asset.id);
    paintPartsConfigureBody(asset, sensors);
  }

  function paintPartsConfigureBody(asset, sensors){
    let html = configSteps(1);

    html += '<div class="cfg-section-title" style="margin-top:16px;">Sensor catalog <span class="cfg-count">'+sensors.length+'</span></div>';
    if(isAdmin()) html += '<button type="button" id="cfgAddSensorBtn" class="cfg-add-sensor-btn">+ Add sensor</button>';
    if(!sensors.length){
      html += '<div class="details-empty">No sensors defined yet.'+(isAdmin() ? ' Click "+ Add sensor" to create one.' : '')+'</div>';
    } else {
      html += '<div class="cfg-table">';
      sensors.forEach(s=>{
        html += '<div class="cfg-sensor-row" data-sensor-id="'+s.id+'">'
          + '<div class="cfg-sensor-main">'
          + '<span class="cfg-sensor-name">'+escapeHtml(s.sensorName)+'</span>'
          + '<span class="cfg-sensor-meta">'+escapeHtml(s.unit||'—')+' · green &lt;'+s.greenMax+' · yellow &lt;'+s.yellowMax+'</span>'
          + '</div>'
          + (isAdmin()
              ? '<div class="cfg-sensor-actions"><button type="button" class="cfg-edit-btn" data-role="edit-sensor" title="Edit sensor">✎</button><button type="button" class="cfg-edit-btn" data-role="del-sensor" title="Delete sensor" style="color:var(--rose);">×</button></div>'
              : '')
          + '</div>';
      });
      html += '</div>';
    }
    html += '<div class="modal-error" id="cfgCatalogError"></div>';

    configureModalBody.innerHTML = html;

    if(isAdmin()){
      const addBtn = document.getElementById('cfgAddSensorBtn');
      if(addBtn) addBtn.addEventListener('click', ()=> paintPartsSensorForm(asset, sensors, null));

      configureModalBody.querySelectorAll('[data-role="edit-sensor"]').forEach(btn=>{
        btn.addEventListener('click', e=>{
          e.stopPropagation();
          const id = Number(btn.closest('.cfg-sensor-row').dataset.sensorId);
          const s = sensors.find(x=>x.id===id);
          if(s) paintPartsSensorForm(asset, sensors, s);
        });
      });
      configureModalBody.querySelectorAll('[data-role="del-sensor"]').forEach(btn=>{
        btn.addEventListener('click', async e=>{
          e.stopPropagation();
          const id = Number(btn.closest('.cfg-sensor-row').dataset.sensorId);
          const s = sensors.find(x=>x.id===id);
          if(!s) return;
          if(!confirm('Delete "'+s.sensorName+'"? Any part currently matched to it will become unassigned.')) return;
          try{
            await apiDeleteSensorCatalog(asset.id, id);
            await refreshPartsConfigure(asset);
          }catch(e){
            document.getElementById('cfgCatalogError').textContent = e.message;
          }
        });
      });
    }
  }

  function paintPartsSensorForm(asset, sensors, existing){
    const s = existing || {sensorName:'', unit:'', greenMax:70, yellowMax:90, simMin:0, simMax:120};
    let html = '<div class="cfg-hint">'+(existing?'Editing sensor':'New sensor')+'</div>'
      + '<label class="field-label">Sensor name</label><input class="field-input" id="cfgSFName" value="'+escapeAttr(s.sensorName)+'">'
      + '<label class="field-label">Unit</label><input class="field-input" id="cfgSFUnit" value="'+escapeAttr(s.unit)+'" placeholder="e.g. °C, %, Nm">'
      + '<label class="field-label">Normal (green) up to</label><input class="field-input" id="cfgSFGreenMax" type="number" step="0.1" value="'+s.greenMax+'">'
      + '<label class="field-label">Warning (yellow) up to — anything higher is critical (red)</label><input class="field-input" id="cfgSFYellowMax" type="number" step="0.1" value="'+s.yellowMax+'">'
      + '<label class="field-label">Simulated value range (used when no real sensor is connected)</label>'
      + '<div style="display:flex;gap:8px;"><input class="field-input" id="cfgSFSimMin" type="number" step="0.1" value="'+s.simMin+'" placeholder="min"><input class="field-input" id="cfgSFSimMax" type="number" step="0.1" value="'+s.simMax+'" placeholder="max"></div>'
      + '<div class="details-actions"><button type="button" id="cfgSFSaveBtn" class="primary-btn">Save</button><button type="button" id="cfgSFCancelBtn" class="secondary-btn">Cancel</button></div>'
      + '<div class="modal-error" id="cfgSFError"></div>';
    configureModalBody.innerHTML = html;
    enhanceThresholdForm('cfgSF');

    document.getElementById('cfgSFCancelBtn').addEventListener('click', ()=> paintPartsConfigureBody(asset, sensors));
    document.getElementById('cfgSFSaveBtn').addEventListener('click', async ()=>{
      const payload = {
        sensorName: document.getElementById('cfgSFName').value.trim() || 'Sensor value',
        unit: document.getElementById('cfgSFUnit').value.trim(),
        greenMax: parseFloat(document.getElementById('cfgSFGreenMax').value),
        yellowMax: parseFloat(document.getElementById('cfgSFYellowMax').value),
        simMin: parseFloat(document.getElementById('cfgSFSimMin').value),
        simMax: parseFloat(document.getElementById('cfgSFSimMax').value),
      };
      if(Number.isNaN(payload.greenMax) || Number.isNaN(payload.yellowMax) || payload.greenMax >= payload.yellowMax){
        document.getElementById('cfgSFError').textContent = 'The normal limit must be a number below the warning limit.';
        return;
      }
      try{
        if(existing) await apiUpdateSensorCatalog(asset.id, existing.id, payload);
        else await apiCreateSensorCatalog(asset.id, payload);
        await refreshPartsConfigure(asset);
      }catch(e){
        document.getElementById('cfgSFError').textContent = e.message;
      }
    });
  }

  // Auth UI — header widget, sign in / create account modal,
  // and (for admins) the user-management modal.
  // ============================================================
  const signInBtn = document.getElementById('signInBtn');
  const userChip = document.getElementById('userChip');
  const roleBadge = document.getElementById('roleBadge');
  const usernameLabel = document.getElementById('usernameLabel');
  const usersBtn = document.getElementById('usersBtn');
  const signOutBtn = document.getElementById('signOutBtn');

  const authModalOverlay = document.getElementById('authModalOverlay');
  const authModalClose = document.getElementById('authModalClose');
  const authTabs = document.getElementById('authTabs');
  const signInForm = document.getElementById('signInForm');
  const signUpForm = document.getElementById('signUpForm');
  const signInError = document.getElementById('signInError');
  const signUpError = document.getElementById('signUpError');

  const usersModalOverlay = document.getElementById('usersModalOverlay');
  const usersModalClose = document.getElementById('usersModalClose');
  const usersListEl = document.getElementById('usersList');
  const newUserForm = document.getElementById('newUserForm');
  const newUserError = document.getElementById('newUserError');

  function requireSignIn(){ openAuthModal('signin'); }

  function openAuthModal(tab){
    authModalOverlay.classList.remove('hidden');
    signInError.textContent = ''; signUpError.textContent = '';
    if(tab){
      [...authTabs.children].forEach(b=> b.classList.toggle('active', b.dataset.authtab===tab));
      signInForm.classList.toggle('hidden', tab!=='signin');
      signUpForm.classList.toggle('hidden', tab!=='signup');
    }
  }
  function closeAuthModal(){ authModalOverlay.classList.add('hidden'); }

  signInBtn.addEventListener('click', ()=> openAuthModal('signin'));
  authModalClose.addEventListener('click', closeAuthModal);
  authModalOverlay.addEventListener('click', e=>{ if(e.target===authModalOverlay) closeAuthModal(); });
  authTabs.addEventListener('click', e=>{
    const btn = e.target.closest('.tab-btn');
    if(!btn) return;
    openAuthModal(btn.dataset.authtab);
  });

  signInForm.addEventListener('submit', async e=>{
    e.preventDefault();
    signInError.textContent = '';
    const username = document.getElementById('signInUsername').value.trim();
    const password = document.getElementById('signInPassword').value;
    try{
      const res = await fetch(API_BASE + '/auth/login', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({username,password})});
      const data = await res.json();
      if(!res.ok) throw new Error(data.error || 'Sign in failed');
      setSession(data.token, data.user);
      closeAuthModal();
      await onAuthChanged();
    }catch(err){ signInError.textContent = err.message; }
  });

  signUpForm.addEventListener('submit', async e=>{
    e.preventDefault();
    signUpError.textContent = '';
    const username = document.getElementById('signUpUsername').value.trim();
    const password = document.getElementById('signUpPassword').value;
    try{
      const res = await fetch(API_BASE + '/auth/register', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({username,password})});
      const data = await res.json();
      if(!res.ok) throw new Error(data.error || 'Could not create account');
      setSession(data.token, data.user);
      closeAuthModal();
      await onAuthChanged();
    }catch(err){ signUpError.textContent = err.message; }
  });

  signOutBtn.addEventListener('click', async ()=>{
    try{ await fetch(API_BASE + '/auth/logout', {method:'POST', headers: authHeaders()}); }catch(e){}
    clearSession();
    await onAuthChanged();
  });

  usersBtn.addEventListener('click', openUsersModal);
  usersModalClose.addEventListener('click', ()=> usersModalOverlay.classList.add('hidden'));
  usersModalOverlay.addEventListener('click', e=>{ if(e.target===usersModalOverlay) usersModalOverlay.classList.add('hidden'); });

  async function openUsersModal(){
    usersModalOverlay.classList.remove('hidden');
    await refreshUsersList();
  }
  async function refreshUsersList(){
    usersListEl.innerHTML = '<div class="details-empty">Loading…</div>';
    try{
      const res = await fetch(API_BASE + '/auth/users', {headers: authHeaders()});
      const users = await res.json();
      if(!res.ok) throw new Error(users.error || 'Failed to load users');
      usersListEl.innerHTML = users.map(u=>(
        '<div class="user-row" data-id="'+u.id+'">'
        + '<span class="u-name">'+escapeHtml(u.username)+'</span>'
        + '<span class="u-meta"><span class="role-badge'+(u.role==='admin'?' admin':'')+'">'+u.role+'</span>'
        + '<button class="u-del" title="Delete user" '+(u.id===currentUser.id?'disabled':'')+'>×</button></span>'
        + '</div>'
      )).join('');
      usersListEl.querySelectorAll('.u-del').forEach(btn=>{
        btn.addEventListener('click', async ()=>{
          const row = btn.closest('.user-row');
          const id = Number(row.dataset.id);
          if(!confirm('Delete this user account?')) return;
          try{
            await fetch(API_BASE + '/auth/users/' + id, {method:'DELETE', headers: authHeaders()});
            await refreshUsersList();
          }catch(e){ alert('Failed to delete user'); }
        });
      });
    }catch(e){
      usersListEl.innerHTML = '<div class="details-empty">'+escapeHtml(e.message)+'</div>';
    }
  }

  newUserForm.addEventListener('submit', async e=>{
    e.preventDefault();
    newUserError.textContent = '';
    const username = document.getElementById('newUserUsername').value.trim();
    const password = document.getElementById('newUserPassword').value;
    const role = document.getElementById('newUserRole').value;
    try{
      const res = await fetch(API_BASE + '/auth/users', {method:'POST', headers: authHeaders({'Content-Type':'application/json'}), body: JSON.stringify({username,password,role})});
      const data = await res.json();
      if(!res.ok) throw new Error(data.error || 'Could not create user');
      newUserForm.reset();
      await refreshUsersList();
    }catch(err){ newUserError.textContent = err.message; }
  });

  async function onAuthChanged(){
    await apiFetchMe();
    signInBtn.classList.toggle('hidden', isSignedIn());
    userChip.classList.toggle('hidden', !isSignedIn());
    if(isSignedIn()){
      usernameLabel.textContent = currentUser.username;
      roleBadge.textContent = currentUser.role;
      roleBadge.classList.toggle('admin', currentUser.role==='admin');
      usersBtn.classList.toggle('hidden', currentUser.role!=='admin');
      const addUserBtn = document.getElementById('addUserBtn');
      if(addUserBtn) addUserBtn.classList.toggle('hidden', currentUser.role!=='admin');
      const initials = currentUser.username.slice(0,2).toUpperCase();
      const av1 = document.getElementById('userAvatar');
      const av2 = document.getElementById('userAvatarLg');
      if(av1) av1.textContent = initials;
      if(av2) av2.textContent = initials;
    }
    if(selected){ showDetailsFor(selected); } // refresh Edit-button visibility
  }

  refreshStats();
  renderRelList();
  onAuthChanged();
  // Scene loads wait for the 3D models (see loadSceneForPlant).
  assetsReady = loadAllFactoryAssets().then(primePartsCapability);
  assetsReady.then(hydrateFromServer).then(pollLivePartReadings);

// ---------- plant hierarchy dropdown (header) ----------
// NOTE: these three trailing blocks are merged into the single top-level
// IIFE that starts this file (their separate "(function(){...})();"
// wrappers removed). They used to be sibling IIFEs, invisible to
// variables declared in the main scene setup above (camTheta, nodes,
// ASSET_LIST, partsCapable, escapeHtml, apiFetchMe, authHeaders,
// isAdmin, etc.) — that mismatch is what threw "camTheta is not
// defined" on load and silently broke the 2D/3D toggle + sidebar.

// ---------- user avatar dropdown (header) ----------
{
  const chip = document.getElementById('userChip');
  const avatar = document.getElementById('userAvatar');
  const addUserBtn = document.getElementById('addUserBtn');
  if(chip && avatar){
  avatar.addEventListener('click', (e)=>{
    e.stopPropagation();
    chip.classList.toggle('open');
  });
  document.addEventListener('click', ()=> chip.classList.remove('open'));
  if(addUserBtn){
    addUserBtn.addEventListener('click', ()=>{
      chip.classList.remove('open');
      document.getElementById('usersBtn').click();
      setTimeout(()=>{
        const u = document.getElementById('newUserUsername');
        if(u) u.focus();
      }, 50);
    });
  }
  } // end if(chip && avatar)

  // ============================================================
  // Sidebar nav — Overview/Assets stay on the main 3D workspace (that IS
  // the asset-placement view); Sensors/Alerts/Analytics/Reports and the
  // Manage group (Users/Roles/Data Sources) open into one shared modal,
  // each rendering its own content from the backend.
  // ============================================================


  const sectionModalOverlay = document.getElementById('sectionModalOverlay');
  const sectionModalTitle = document.getElementById('sectionModalTitle');
  const sectionModalBody = document.getElementById('sectionModalBody');
  document.getElementById('sectionModalClose').addEventListener('click', closeSectionModal);
  sectionModalOverlay.addEventListener('click', e=>{ if(e.target===sectionModalOverlay) closeSectionModal(); });
  function openSectionModal(title){
    sectionModalTitle.textContent = title;
    sectionModalBody.innerHTML = '<div class="sm-empty">Loading…</div>';
    sectionModalOverlay.classList.remove('hidden');
  }
  function closeSectionModal(){ sectionModalOverlay.classList.add('hidden'); }

  const navItems = {
    navOverview: document.getElementById('navOverview'),
    navAssets: document.getElementById('navAssets'),
    navSensors: document.getElementById('navSensors'),
    navAlerts: document.getElementById('navAlerts'),
    navAnalytics: document.getElementById('navAnalytics'),
    navReports: document.getElementById('navReports'),
    navUsers: document.getElementById('navUsers'),
    navRoles: document.getElementById('navRoles'),
    navDataSources: document.getElementById('navDataSources'),
  };
  function setActiveNav(key){
    Object.entries(navItems).forEach(([k, el])=> el && el.classList.toggle('active', k===key));
  }

  // Wraps a fetch/apiJson call with a hard timeout so a slow or stuck
  // request can't leave a modal stuck on "Loading…" forever.
  function withTimeout(promise, ms){
    return Promise.race([
      promise,
      new Promise((_, reject)=> setTimeout(()=> reject(new Error('Timed out')), ms)),
    ]);
  }

  async function renderSensorsSection(){
    openSectionModal('Sensors');
    try{
      const perNode = await Promise.all(nodes.map(async n=>{
        const asset = ASSET_LIST.find(a=>a.id===n.type);
        const name = asset ? asset.name : n.type;
        if(partsCapable[n.type]){
          try{
            const [partReadings, cfgList] = await withTimeout(Promise.all([
              apiJson('/parts/readings/'+n.id),
              partsListCache[n.id] ? Promise.resolve(partsListCache[n.id].list) : apiGetPartsList(n.id, n.type),
            ]), 8000);
            return partReadings.map(r=>{
              const cfg = cfgList.find(c=>c.partKey===r.partKey);
              return {node:n.name+' — '+name, sensor: cfg ? cfg.partName+' · '+(cfg.sensorName||'') : r.partKey, value: r.value, unit: cfg ? cfg.unit : '', when: r.updatedAt};
            });
          }catch(e){ return []; }
        } else {
          try{
            const r = await withTimeout(apiJson('/sensors/reading/'+n.id), 8000);
            return r ? [{node:n.name, sensor: name+' sensor', value: r.value, unit:'', when: r.updatedAt}] : [];
          }catch(e){ return []; }
        }
      }));
      const rows = perNode.flat();
      if(!rows.length){ sectionModalBody.innerHTML = '<div class="sm-empty">No live sensor readings yet — place a model and (for the CNC) match a sensor via Configure.</div>'; return; }
      sectionModalBody.innerHTML = '<table><thead><tr><th>Asset</th><th>Sensor</th><th>Value</th><th>Updated</th></tr></thead><tbody>'
        + rows.map(r=>'<tr><td>'+escapeHtml(r.node)+'</td><td>'+escapeHtml(r.sensor)+'</td><td class="mono">'+r.value+(r.unit?' '+escapeHtml(r.unit):'')+'</td><td>'+fmtWhen(r.when)+'</td></tr>').join('')
        + '</tbody></table>';
    }catch(e){
      sectionModalBody.innerHTML = '<div class="sm-empty">Could not load sensors.</div>';
    }
  }

  async function renderAlertsSection(){
    openSectionModal('Alerts');
    try{
      const [summary, alerts] = await withTimeout(Promise.all([apiJson('/alerts/summary'), apiJson('/alerts?limit=100')]), 8000);
      let html = '<div class="sm-kpis">'
        + '<div class="sm-kpi"><div class="k">Critical</div><div class="v">'+summary.critical+'</div></div>'
        + '<div class="sm-kpi"><div class="k">Warning</div><div class="v">'+summary.warning+'</div></div>'
        + '<div class="sm-kpi"><div class="k">Info</div><div class="v">'+summary.info+'</div></div>'
        + '<div class="sm-kpi"><div class="k">Active total</div><div class="v">'+summary.total+'</div></div>'
        + '</div>';
      if(!alerts.length){ html += '<div class="sm-empty">No alerts yet.</div>'; }
      else {
        html += '<table><thead><tr><th>Severity</th><th>Asset</th><th>Message</th><th>Status</th><th>Raised</th><th></th></tr></thead><tbody>'
          + alerts.map(a=>'<tr><td><span class="sev-pill '+a.severity+'">'+a.severity+'</span></td><td>'+escapeHtml(a.nodeName)+'</td><td>'+escapeHtml(a.message)+'</td><td>'+a.status+(a.acknowledged?' · ack’d':'')+'</td><td>'+fmtWhen(a.createdAt)+'</td>'
            + '<td>'+(a.status==='active' && isSignedIn() ? '<button class="sm-export-btn" data-ack="'+a.id+'" style="margin:0;">Ack</button>' : '')+'</td></tr>').join('')
          + '</tbody></table>';
      }
      sectionModalBody.innerHTML = html;
      sectionModalBody.querySelectorAll('[data-ack]').forEach(btn=>{
        btn.addEventListener('click', async ()=>{
          try{ await apiJson('/alerts/'+btn.dataset.ack, {method:'PATCH', body: JSON.stringify({acknowledged:true})}); renderAlertsSection(); refreshAlertsBadge(); }catch(e){}
        });
      });
    }catch(e){ sectionModalBody.innerHTML = '<div class="sm-empty">Could not load alerts.</div>'; }
  }

  async function renderAnalyticsSection(){
    openSectionModal('Analytics');
    try{
      const [summary, top5, trend] = await withTimeout(Promise.all([apiJson('/kpi/summary'), apiJson('/kpi/energy/top?limit=5'), apiJson('/kpi/oee/trend?days=5')]), 8000);
      let html = '<div class="sm-kpis">'
        + '<div class="sm-kpi"><div class="k">OEE</div><div class="v">'+(summary.oeePercent!=null?summary.oeePercent+'%':'—')+'</div></div>'
        + '<div class="sm-kpi"><div class="k">Energy</div><div class="v">'+summary.totalEnergyMw+' MW</div></div>'
        + '<div class="sm-kpi"><div class="k">Alerts</div><div class="v">'+(summary.alerts.critical+summary.alerts.warning+summary.alerts.info)+'</div></div>'
        + '<div class="sm-kpi"><div class="k">Assets</div><div class="v">'+summary.assets.total+'</div></div>'
        + '</div>';
      html += '<h3>Top 5 assets by energy</h3>';
      html += top5.length ? '<table><thead><tr><th>Asset</th><th>Type</th><th>Energy</th></tr></thead><tbody>'
        + top5.map(t=>'<tr><td>'+escapeHtml(t.name)+'</td><td>'+escapeHtml(t.type)+'</td><td class="mono">'+Number(t.energyKw).toFixed(1)+' kW</td></tr>').join('')
        + '</tbody></table>' : '<div class="sm-empty">No assets placed yet.</div>';
      html += '<h3>OEE trend (5 days)</h3>';
      html += '<table><thead><tr><th>Date</th><th>OEE</th></tr></thead><tbody>'
        + trend.map(t=>'<tr><td>'+t.date+'</td><td class="mono">'+t.oee+'%</td></tr>').join('')
        + '</tbody></table>';
      sectionModalBody.innerHTML = html;
    }catch(e){ sectionModalBody.innerHTML = '<div class="sm-empty">Could not load analytics.</div>'; }
  }

  async function renderReportsSection(){
    openSectionModal('Reports');
    sectionModalBody.innerHTML = '<div class="sm-empty">Building the report…</div>';
    const ids = nodes.map(n=>n.id).join(',');
    let r;
    try{ r = await withTimeout(apiJson('/reports/summary?ids='+ids), 15000); }
    catch(e){ sectionModalBody.innerHTML = '<div class="sm-empty">Could not build the report — try again.</div>'; return; }
    const pct = v=> v==null ? '—' : v.toFixed(1)+'%';
    const fmtDate = d=> { try{ return new Date(d+'T00:00:00').toLocaleDateString(undefined,{weekday:'short', day:'numeric', month:'short'}); }catch(e){ return d; } };
    const outTotal = r.days.reduce((a,d)=> a + d.outOfRange.warn + d.outOfRange.crit, 0);
    const oees = r.days.map(d=>d.oee).filter(v=>v!=null);
    const avgOee = oees.length ? oees.reduce((a,b)=>a+b,0)/oees.length : null;
    const machines = r.machines.slice().sort((a,b)=> (a.healthyPct??101) - (b.healthyPct??101));
    let html = '<div class="rp-head"><div><b>Last '+r.retentionDays+' days</b> · '+(r.from?fmtDate(r.from):'—')+' – '+fmtDate(r.to)
      + '<span class="rp-note">Simulated sensor data, one sample every '+r.sampleMinutes+' min per sensor. Data older than '+r.retentionDays+' days is removed automatically; the simulator keeps adding new data.</span></div>'
      + '<div class="rp-btns"><a class="sm-export-btn" href="/api/reports/history.csv?ids='+ids+'" download>⬇ Hourly history (CSV)</a>'
      + '<button class="sm-export-btn" id="exportCsvBtn" type="button">⬇ Current readings (CSV)</button></div></div>';
    html += '<div class="sm-kpis">'
      + '<div class="sm-kpi"><div class="k">Machines</div><div class="v">'+r.machines.length+'</div></div>'
      + '<div class="sm-kpi"><div class="k">Readings stored</div><div class="v">'+r.totalSamples.toLocaleString()+'</div></div>'
      + '<div class="sm-kpi"><div class="k">Out-of-range readings</div><div class="v">'+outTotal.toLocaleString()+'</div></div>'
      + '<div class="sm-kpi"><div class="k">Average OEE</div><div class="v">'+pct(avgOee)+'</div></div>'
      + '</div>';
    html += '<h3>Day by day</h3><table><thead><tr><th>Day</th><th>Readings</th><th>OEE</th><th>Readings in warning</th><th>Readings critical</th></tr></thead><tbody>'
      + r.days.map(d=>'<tr><td>'+fmtDate(d.date)+'</td><td class="mono">'+d.samples.toLocaleString()+'</td><td class="mono">'+pct(d.oee)+'</td><td class="mono">'+d.outOfRange.warn.toLocaleString()+'</td><td class="mono">'+d.outOfRange.crit.toLocaleString()+'</td></tr>').join('')
      + '</tbody></table>';
    html += '<h3>Machines (least healthy first)</h3><table><thead><tr><th>Machine</th><th>Sensors</th><th>In normal range</th><th>Warning</th><th>Critical</th><th>Worst sensor</th></tr></thead><tbody>'
      + machines.map(m=>{
          const worst = m.sensors.slice().sort((a,b)=> (b.max-b.green)/(b.yellow-b.green||1) - (a.max-a.green)/(a.yellow-a.green||1))[0];
          const cls = m.healthyPct==null ? '' : m.healthyPct >= 95 ? 'ok' : m.healthyPct >= 85 ? 'warn' : 'crit';
          return '<tr><td>'+escapeHtml(m.name)+'</td><td class="mono">'+m.sensors.length+'</td><td><span class="rp-pill '+cls+'">'+pct(m.healthyPct)+'</span></td>'
            + '<td class="mono">'+m.warnSamples+'</td><td class="mono">'+m.critSamples+'</td>'
            + '<td>'+(worst ? escapeHtml(worst.name)+' <span class="mono rp-dim">avg '+worst.avg+' · max '+worst.max+(worst.unit?' '+escapeHtml(worst.unit):'')+'</span>' : '—')+'</td></tr>';
        }).join('')
      + '</tbody></table>';
    sectionModalBody.innerHTML = html;
    document.getElementById('exportCsvBtn').addEventListener('click', async ()=>{
      const exportBtn = document.getElementById('exportCsvBtn');
      exportBtn.disabled = true; exportBtn.textContent = 'Preparing…';
      try{
        const perNode = await withTimeout(Promise.all(nodes.map(async n=>{
          if(partsCapable[n.type]){
            try{
              const partReadings = await apiJson('/parts/readings/'+n.id);
              return partReadings.map(r=>[n.name, n.type, r.partKey, r.value, r.updatedAt]);
            }catch(e){ return []; }
          } else {
            try{
              const r = await apiJson('/sensors/reading/'+n.id);
              return r ? [[n.name, n.type, 'sensor', r.value, r.updatedAt]] : [];
            }catch(e){ return []; }
          }
        })), 8000);
        const rows = [['Asset','Type','Sensor/Part','Value','Updated'], ...perNode.flat()];
        const csv = rows.map(r=> r.map(v=> '"'+String(v==null?'':v).replace(/"/g,'""')+'"').join(',')).join('\n');
        const blob = new Blob([csv], {type:'text/csv'});
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = 'twinops-readings.csv'; a.click();
        URL.revokeObjectURL(a.href);
      }catch(e){
        alert('Could not build the export in time — try again.');
      }finally{
        exportBtn.disabled = false; exportBtn.textContent = '⬇ Current readings (CSV)';
      }
    });
  }

  async function renderUsersSection(){
    if(isAdmin()){ closeSectionModal(); document.getElementById('usersBtn').click(); return; }
    openSectionModal('Users');
    sectionModalBody.innerHTML = '<div class="sm-empty">Sign in as an admin to manage users.</div>';
  }

  async function renderRolesSection(){
    openSectionModal('Roles');
    let html = '<div class="sm-empty" style="text-align:left;padding:0 0 14px;">'
      + '<b>admin</b> — manage users, upload/edit the asset library, edit component spec sheets, configure sensors and data sources, clear the scene.<br><br>'
      + '<b>user</b> — place, move, connect and remove models; view everything.<br><br>'
      + 'Anonymous visitors can view the scene read-only.'
      + '</div>';
    if(isAdmin()){
      try{
        const users = await apiJson('/auth/users');
        html += '<table><thead><tr><th>Username</th><th>Role</th></tr></thead><tbody>'
          + users.map(u=>'<tr><td>'+escapeHtml(u.username)+'</td><td>'+u.role+'</td></tr>').join('')
          + '</tbody></table>';
      }catch(e){}
    }
    sectionModalBody.innerHTML = html;
  }

  async function renderDataSourcesSection(){
    openSectionModal('Data Sources');
    if(!isAdmin()){ sectionModalBody.innerHTML = '<div class="sm-empty">Sign in as an admin to view configured data sources.</div>'; return; }
    try{
      const rows = await withTimeout(apiJson('/sensors/sources'), 8000);
      sectionModalBody.innerHTML = rows.length
        ? '<table><thead><tr><th>Asset</th><th>Source key</th><th>Protocol</th><th>Linked</th></tr></thead><tbody>'
          + rows.map(r=>'<tr><td>'+escapeHtml(r.nodeName)+'</td><td class="mono">'+escapeHtml(r.sourceKey)+'</td><td>'+escapeHtml(r.protocol)+'</td><td>'+fmtWhen(r.createdAt)+'</td></tr>').join('')
          + '</tbody></table>'
        : '<div class="sm-empty">No external data sources linked yet — set one via a component\'s Configure panel.</div>';
    }catch(e){ sectionModalBody.innerHTML = '<div class="sm-empty">Could not load data sources.</div>'; }
  }

  const paletteEl = document.getElementById('palette');
  if(navItems.navOverview) navItems.navOverview.addEventListener('click', ()=>{ setActiveNav('navOverview'); closeSectionModal(); paletteEl.classList.add('collapsed'); });
  if(navItems.navAssets) navItems.navAssets.addEventListener('click', ()=>{ closeSectionModal(); const open = paletteEl.classList.toggle('collapsed') === false; setActiveNav(open ? 'navAssets' : 'navOverview'); });
  if(navItems.navSensors) navItems.navSensors.addEventListener('click', ()=>{ setActiveNav('navSensors'); renderSensorsSection(); });
  if(navItems.navAlerts) navItems.navAlerts.addEventListener('click', ()=>{ setActiveNav('navAlerts'); renderAlertsSection(); });
  if(navItems.navAnalytics) navItems.navAnalytics.addEventListener('click', ()=>{ setActiveNav('navAnalytics'); renderAnalyticsSection(); });
  if(navItems.navReports) navItems.navReports.addEventListener('click', ()=>{ setActiveNav('navReports'); renderReportsSection(); });
  if(navItems.navUsers) navItems.navUsers.addEventListener('click', ()=>{ setActiveNav('navUsers'); renderUsersSection(); });
  if(navItems.navRoles) navItems.navRoles.addEventListener('click', ()=>{ setActiveNav('navRoles'); renderRolesSection(); });
  if(navItems.navDataSources) navItems.navDataSources.addEventListener('click', ()=>{ setActiveNav('navDataSources'); renderDataSourcesSection(); });

  const navAlertsBadge = document.getElementById('navAlertsBadge');
  async function refreshAlertsBadge(){
    try{
      const summary = await apiJson('/alerts/summary');
      if(navAlertsBadge){
        if(summary.total > 0){ navAlertsBadge.textContent = summary.total > 99 ? '99+' : summary.total; navAlertsBadge.classList.remove('hidden'); }
        else navAlertsBadge.classList.add('hidden');
      }
    }catch(e){}
  }
  refreshAlertsBadge();
  setInterval(refreshAlertsBadge, 8000);

  // ============================================================
  // 2D / 3D view toggle — "2D" locks the camera to a straight top-down
  // look (no orbit rotate; scroll-zoom and node dragging still work).
  // "3D" restores the normal orbit angle.
  // ============================================================
  is2D = false;
  let saved3DAngle = {theta: camTheta, phi: camPhi};
  const view3dBtn = document.getElementById('view3dBtn');
  const view2dBtn = document.getElementById('view2dBtn');
  const hdrView3dBtn = document.getElementById('hdrView3dBtn');
  const hdrView2dBtn = document.getElementById('hdrView2dBtn');

  function setViewMode(mode){
    is2D = mode === '2d';
    if(view3dBtn) view3dBtn.classList.toggle('active', !is2D);
    if(view2dBtn) view2dBtn.classList.toggle('active', is2D);
    if(hdrView3dBtn) hdrView3dBtn.classList.toggle('active', !is2D);
    if(hdrView2dBtn) hdrView2dBtn.classList.toggle('active', is2D);

    if (typeof currentHierarchyLevel !== 'undefined' && currentHierarchyLevel === 'map') {
      selectPlantAndEnter(currentActivePlant);
    }

    if(is2D){
      if (typeof camPhi === 'number' && camPhi > 0.1) {
        saved3DAngle = {theta: camTheta, phi: camPhi};
      }
      camTheta = 0; camPhi = 0.02;
    } else {
      camTheta = (saved3DAngle && typeof saved3DAngle.theta === 'number') ? saved3DAngle.theta : 0.8;
      camPhi = (saved3DAngle && saved3DAngle.phi > 0.1) ? saved3DAngle.phi : 0.6;
    }
    updateCamera();
  }
  if(view3dBtn) view3dBtn.addEventListener('click', ()=> setViewMode('3d'));
  if(view2dBtn) view2dBtn.addEventListener('click', ()=> setViewMode('2d'));
  if(hdrView3dBtn) hdrView3dBtn.addEventListener('click', ()=> setViewMode('3d'));
  if(hdrView2dBtn) hdrView2dBtn.addEventListener('click', ()=> setViewMode('2d'));

  // Camera toolbar interactions
  const camPanBtn = document.getElementById('camPanBtn');
  const camRotateBtn = document.getElementById('camRotateBtn');
  const camZoomInBtn = document.getElementById('camZoomInBtn');
  const camZoomOutBtn = document.getElementById('camZoomOutBtn');
  const camCenterBtn = document.getElementById('camCenterBtn');

  if(camPanBtn) {
    camPanBtn.addEventListener('click', () => {
      camInteractionMode = 'pan';
      camPanBtn.classList.add('active');
      if(camRotateBtn) camRotateBtn.classList.remove('active');
    });
  }
  
  if(camRotateBtn) {
    camRotateBtn.addEventListener('click', () => {
      camInteractionMode = 'rotate';
      camRotateBtn.classList.add('active');
      if(camPanBtn) camPanBtn.classList.remove('active');
    });
  }
  
  if(camZoomInBtn) {
    camZoomInBtn.addEventListener('click', () => {
      camDist -= 1.5;
      updateCamera();
    });
  }
  
  if(camZoomOutBtn) {
    camZoomOutBtn.addEventListener('click', () => {
      camDist += 1.5;
      updateCamera();
    });
  }
  
  if(camCenterBtn) {
    camCenterBtn.addEventListener('click', () => {
      camTheta = 0.7; 
      camPhi = 1.05; 
      camDist = 9;
      camTarget.set(0, 0.6, 0);
      updateCamera();
    });
  }
  // Draggable nodeToolbar
  const nodeToolbar = document.getElementById('nodeToolbar');
  const ntDragHandle = document.getElementById('nodeToolbarDragHandle');
  if(nodeToolbar && ntDragHandle) {
    let ntDragging = false;
    let ntOffsetX = 0;
    let ntOffsetY = 0;
    ntDragHandle.addEventListener('pointerdown', (e) => {
      ntDragging = true;
      ntDragHandle.setPointerCapture(e.pointerId);
      const rect = nodeToolbar.getBoundingClientRect();
      const parentRect = nodeToolbar.parentElement.getBoundingClientRect();
      ntOffsetX = e.clientX - rect.left;
      ntOffsetY = e.clientY - rect.top;
    });
    ntDragHandle.addEventListener('pointermove', (e) => {
      if(!ntDragging) return;
      const parentRect = nodeToolbar.parentElement.getBoundingClientRect();
      const z = window.EdgeAIFit ? EdgeAIFit.zoom() : 1;   // screen px → CSS px (zoomed page)
      let newX = (e.clientX - parentRect.left - ntOffsetX) / z;
      let newY = (e.clientY - parentRect.top - ntOffsetY) / z;
      // Keep within bounds
      newX = Math.max(0, Math.min(newX, parentRect.width / z - nodeToolbar.offsetWidth));
      newY = Math.max(0, Math.min(newY, parentRect.height / z - nodeToolbar.offsetHeight));
      
      // Override default positioning
      nodeToolbar.style.top = newY + 'px';
      nodeToolbar.style.left = newX + 'px';
      nodeToolbar.style.right = 'auto'; // Disable default right pinning
    });
    ntDragHandle.addEventListener('pointerup', (e) => {
      ntDragging = false;
      ntDragHandle.releasePointerCapture(e.pointerId);
    });
  }
} // end avatar-dropdown + sidebar-nav merged block

// --- DASHBOARD CHARTS & STATS ---
async function initDashboardData() {
  try {
    // Top KPIs
    const oee = await apiJson('/stats/oee').catch(() => ({ value: 0 }));
    const kpiOee = document.getElementById('kpiOee');
    if(kpiOee) kpiOee.textContent = Math.round(oee.value) + '%';

    const energy = await apiJson('/stats/energy').catch(() => ({ value: 0 }));
    const kpiEnergy = document.getElementById('kpiEnergy');
    if(kpiEnergy) kpiEnergy.textContent = energy.value + ' MW';

    const alerts = await apiJson('/stats/alerts').catch(() => ({ total: 0 }));
    const kpiAlerts = document.getElementById('kpiAlerts');
    if(kpiAlerts) kpiAlerts.textContent = alerts.total;

    const assets = await apiJson('/stats/assets').catch(() => ({ total: 0, online: 0 }));
    const kpiAssets = document.getElementById('kpiAssets');
    if(kpiAssets) kpiAssets.textContent = assets.total;

    // Data Source Button
    const dsSaveBtn = document.getElementById('dsSaveBtn');
    if (dsSaveBtn) {
      dsSaveBtn.addEventListener('click', async () => {
        if (!selected) return;
        const protocol = document.getElementById('dsProtocol').value;
        const interval = document.getElementById('dsInterval').value;
        dsSaveBtn.textContent = 'Saving...';
        try {
          await apiJson('/nodes/' + selected.id + '/datasource', { method: 'PATCH', body: JSON.stringify({ protocol, interval }) });
          setTimeout(() => dsSaveBtn.textContent = 'Saved!', 500);
          setTimeout(() => dsSaveBtn.textContent = 'Save Changes', 2000);
        } catch (e) {
          dsSaveBtn.textContent = 'Error';
          setTimeout(() => dsSaveBtn.textContent = 'Save Changes', 2000);
        }
      });
    }

    // Charts
    if (!window.Chart) return;
    applyChartTheme();

    const tempRes = await apiJson('/analytics/temperature').catch(() => null);
    if(tempRes && document.getElementById('chartTemp')) {
      new Chart(document.getElementById('chartTemp'), {
        type: 'line',
        data: tempRes,
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
      });
    }

    const vibRes = await apiJson('/analytics/vibration').catch(() => null);
    if(vibRes && document.getElementById('chartVib')) {
      new Chart(document.getElementById('chartVib'), {
        type: 'line',
        data: vibRes,
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
      });
    }

    const engRes = await apiJson('/analytics/energy').catch(() => null);
    if(engRes && document.getElementById('chartEnergy')) {
      new Chart(document.getElementById('chartEnergy'), {
        type: 'bar',
        data: engRes,
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
      });
    }

    const oeeRes = await apiJson('/analytics/oee-trend').catch(() => null);
    if(oeeRes && document.getElementById('chartOee')) {
      new Chart(document.getElementById('chartOee'), {
        type: 'line',
        data: oeeRes,
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, elements: { line: { tension: 0.3 } } }
      });
    }

    const alertSumRes = await apiJson('/alerts/summary').catch(() => ({ critical: 0, warning: 0, info: 0 }));
    if(document.getElementById('chartAlerts')) {
      const sumLabels = ['Critical', 'Warning', 'Info'];
      const sumData = [alertSumRes.critical || 0, alertSumRes.warning || 0, alertSumRes.info || 0];
      new Chart(document.getElementById('chartAlerts'), {
        type: 'doughnut',
        data: { labels: sumLabels, datasets: [{ data: sumData, backgroundColor: ['#E23827', '#F0A020', '#005BA1'] }] },
        options: { responsive: true, maintainAspectRatio: false, cutout: '70%', plugins: { legend: { position: 'right' } } }
      });
    }
    
    if(document.getElementById('chartStatus')) {
      new Chart(document.getElementById('chartStatus'), {
        type: 'doughnut',
        data: { labels: ['Online', 'Offline'], datasets: [{ data: [assets.online, assets.total - assets.online], backgroundColor: ['#1E9E5A', (window.AppTheme && AppTheme.cssVar('--surface-3')) || '#E7EAED'] }] },
        options: { responsive: true, maintainAspectRatio: false, cutout: '70%', plugins: { legend: { position: 'right' } } }
      });
    }
  } catch (e) {
    console.error('Error loading dashboard data', e);
  }
}
initDashboardData();

// ============================================================================
// NAVIGATION ROUTING (SPA)
// ============================================================================
const navOverview = document.getElementById('navOverview');
const navAnalytics = document.getElementById('navAnalytics');
const dashTop = document.getElementById('dashTop');
const dashMid = document.querySelector('.dash-mid');
const dashBottom = document.getElementById('dashBottom');
const sidePanel = document.getElementById('side');
const palettePanel = document.getElementById('palette');

if (navOverview && navAnalytics) {
  navOverview.addEventListener('click', () => {
    document.querySelectorAll('#navRail .nav-item').forEach(n => n.classList.remove('active'));
    navOverview.classList.add('active');
    document.body.classList.remove('dt-analytics');

    if(palettePanel) palettePanel.classList.remove('hidden');
    if(dashMid) dashMid.classList.remove('hidden');
    if(sidePanel) sidePanel.classList.remove('hidden');
    if(dashTop) dashTop.classList.add('hidden');
    if(dashBottom) dashBottom.classList.add('hidden');
  });

  navAnalytics.addEventListener('click', () => {
    document.querySelectorAll('#navRail .nav-item').forEach(n => n.classList.remove('active'));
    navAnalytics.classList.add('active');
    document.body.classList.add('dt-analytics');

    if(palettePanel) palettePanel.classList.add('hidden');
    if(dashMid) dashMid.classList.add('hidden');
    if(sidePanel) sidePanel.classList.add('hidden');
    if(dashTop) dashTop.classList.remove('hidden');
    if(dashBottom) dashBottom.classList.remove('hidden');
  });
}

// Node Toolbar Toggle Logic
const ntToggleBtn = document.getElementById('ntToggleBtn');
const nodeToolbarBody = document.getElementById('nodeToolbarBody');
if (ntToggleBtn && nodeToolbarBody) {
  ntToggleBtn.addEventListener('click', () => {
    nodeToolbarBody.classList.toggle('hidden');
    if (nodeToolbarBody.classList.contains('hidden')) {
      ntToggleBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 14px; height: 14px;"><path d="M6 9l6 6 6-6"/></svg>';
    } else {
      ntToggleBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 14px; height: 14px;"><path d="M18 15l-6-6-6 6"/></svg>';
    }
  });
}

// ============================================================================
// LEVEL 1: ENTERPRISE MAP VIEW & PLANT HIERARCHY CONTROLLER
// ============================================================================
let currentHierarchyLevel = 'map'; // 'map' (Level 1) or 'plant' (Level 2)
let mapZoomScale = 1.0;
let mapPanX = 0;
let mapPanY = 0;

function switchHierarchyLevel(level, updateHash = true) {
  currentHierarchyLevel = level;
  
  // Hide entire sidebar on map/region views, show only on factory (plant) layout
  const navRail = document.getElementById('navRail');
  if (navRail) {
    navRail.style.display = (level === 'plant') ? 'flex' : 'none';
  }

  const mapEl = document.getElementById('enterpriseMapView');
  const regionEl = document.getElementById('regionalView');
  const paletteEl = document.getElementById('palette');
  const dashboardGridEl = document.getElementById('dashboardGrid');
  const sideEl = document.getElementById('side');
  const labelLayerEl = document.getElementById('labelLayer');

  const navGlobalMap = document.getElementById('navGlobalMap');
  const navOverview = document.getElementById('navOverview');
  const viewMapTopBtnText = document.getElementById('viewMapTopBtnText');
  const breadcrumbPlantName = document.getElementById('breadcrumbPlantName');
  const hdrViewToggle = document.getElementById('headerViewToggle');
  const liveBadge = document.querySelector('.live-badge');
  const plantSelect = document.getElementById('plantSelect');
  const hdrBreadcrumbs = document.querySelector('.header-breadcrumbs');
  
  const brandText = document.getElementById('brandText');
  const headerRegionBreadcrumb = document.getElementById('headerRegionBreadcrumb');
  const showroomBack = document.getElementById('showroomBackBtn');
  if (showroomBack) showroomBack.hidden = level !== 'plant';

  if (level === 'plant') {
    // Show 3D/2D Plant Showroom
    if (mapEl) mapEl.classList.add('view-hidden');
    if (regionEl) regionEl.classList.add('view-hidden');
    if (paletteEl) paletteEl.classList.remove('view-hidden');
    if (paletteEl) paletteEl.classList.add('collapsed');   // factory only; the Assets button opens the list
    if (dashboardGridEl) dashboardGridEl.classList.remove('view-hidden');
    if (sideEl) sideEl.classList.remove('view-hidden');
    if (labelLayerEl) labelLayerEl.classList.remove('view-hidden');

    if (hdrViewToggle) hdrViewToggle.style.display = '';
    if (liveBadge) liveBadge.style.display = '';
    if (plantSelect) plantSelect.style.display = '';
    if (hdrBreadcrumbs) hdrBreadcrumbs.style.display = '';
    if (brandText) brandText.style.display = '';
    if (headerRegionBreadcrumb) headerRegionBreadcrumb.style.display = 'none';

    document.querySelectorAll('#navRail .nav-item').forEach(n => n.classList.remove('active'));
    if (navOverview) navOverview.classList.add('active');

    const currentPlantInfo = plantConfig[currentActivePlant] || plantConfig.alpha;
    const factoryName = document.getElementById('factoryName');
    if (factoryName) Flags.fill(factoryName, currentPlantInfo.flag, currentPlantInfo.name + (currentPlantInfo.city ? ' · ' + currentPlantInfo.city : ''));
    if (breadcrumbPlantName) Flags.fill(breadcrumbPlantName, currentPlantInfo.flag, currentPlantInfo.name);
    const plantBtnLabel = document.getElementById('plantBtnLabel');
    if (plantBtnLabel) Flags.fill(plantBtnLabel, currentPlantInfo.flag, currentPlantInfo.name);
    const hdrView3d = document.getElementById('hdrView3dBtn');
    const hdrView2d = document.getElementById('hdrView2dBtn');
    if (hdrView3d) hdrView3d.classList.toggle('active', typeof is2D !== 'undefined' ? !is2D : true);
    if (hdrView2d) hdrView2d.classList.toggle('active', typeof is2D !== 'undefined' ? is2D : false);

    if (updateHash) {
      try { history.pushState({ level: 'plant' }, '', '#plant'); } catch(e){ window.location.hash = '#plant'; }
    }

    pauseGlobeLoop();
    setTimeout(() => {
      window.dispatchEvent(new Event('resize'));
      if (typeof updateCamera === 'function') updateCamera();
      if (typeof render === 'function') render();
    }, 60);
  } else if (level === 'region') {
    // Show Level 1.5 Regional View
    if (mapEl) mapEl.classList.add('view-hidden');
    if (regionEl) regionEl.classList.remove('view-hidden');
    if (paletteEl) paletteEl.classList.add('view-hidden');
    if (dashboardGridEl) dashboardGridEl.classList.add('view-hidden');
    if (sideEl) sideEl.classList.add('view-hidden');
    if (labelLayerEl) labelLayerEl.classList.add('view-hidden');

    // Main header features
    if (hdrViewToggle) hdrViewToggle.style.display = 'none';
    if (liveBadge) liveBadge.style.display = 'none';
    if (plantSelect) plantSelect.style.display = 'none';
    if (hdrBreadcrumbs) hdrBreadcrumbs.style.display = 'none';
    if (brandText) brandText.style.display = 'none';
    if (headerRegionBreadcrumb) headerRegionBreadcrumb.style.display = '';

    document.querySelectorAll('#navRail .nav-item').forEach(n => n.classList.remove('active'));
    
    if (updateHash) {
      try { history.pushState({ level: 'region' }, '', '#region'); } catch(e){ window.location.hash = '#region'; }
    }
    
    pauseGlobeLoop();
  } else {
    // Show Level 1 Enterprise Globe View
    if (mapEl) mapEl.classList.remove('view-hidden');
    if (regionEl) regionEl.classList.add('view-hidden');
    if (paletteEl) paletteEl.classList.add('view-hidden');
    if (dashboardGridEl) dashboardGridEl.classList.add('view-hidden');
    if (sideEl) sideEl.classList.add('view-hidden');
    if (labelLayerEl) labelLayerEl.classList.add('view-hidden');

    if (hdrViewToggle) hdrViewToggle.style.display = 'none';
    if (liveBadge) liveBadge.style.display = 'none';
    if (plantSelect) plantSelect.style.display = 'none';
    if (hdrBreadcrumbs) hdrBreadcrumbs.style.display = 'none';
    if (brandText) brandText.style.display = '';
    if (headerRegionBreadcrumb) headerRegionBreadcrumb.style.display = 'none';

    document.querySelectorAll('#navRail .nav-item').forEach(n => n.classList.remove('active'));
    if (navGlobalMap) navGlobalMap.classList.add('active');

    if (updateHash) {
      try { history.pushState({ level: 'map' }, '', '#map'); } catch(e){ window.location.hash = '#map'; }
    }

    startGlobeLoop();
    resizeGlobeCanvas();
  }
}

// ============================================================================
// PLANT DEFINITIONS & ENTERPRISE FLEET DATA
// ============================================================================
const countryConfig = {
  india: { key: 'india', name: 'India', flag: '🇮🇳', lat: 20.5937, lng: 78.9629, plants: ['alpha', 'beta', 'gamma', 'delta'], mapUrl: 'assets/maps/india.svg' },
  germany: { key: 'germany', name: 'Germany', flag: '🇩🇪', lat: 51.1657, lng: 10.4515, plants: ['omega'], mapUrl: 'assets/maps/germany.svg' },
  usa: { key: 'usa', name: 'USA', flag: '🇺🇸', lat: 37.0902, lng: -95.7129, plants: ['sigma'], mapUrl: 'assets/maps/usa.svg' },
  uae: { key: 'uae', name: 'UAE', flag: '🇦🇪', lat: 24.4539, lng: 54.3773, plants: ['zeta', 'eta', 'theta'], mapUrl: 'assets/maps/uae.svg' }
};

const plantConfig = {
  alpha: { id: 1, key: 'alpha', name: 'Alpha IoT Hub', flag: '🇮🇳', city: 'Indore', country: 'India', lat: 22.7196, lng: 75.8577, oee: '88.5%', production: '52.3 Mt', sec: '68.7 kWh/t', tsr: '96.4%', capacity: '5.2 Mt/Year', commissioned: '2012', assets: '14 Online', power: '1.24 MW', status: 'Operational', statusClass: 'ok', color: 0x005BA1 },
  beta: { id: 4, key: 'beta', name: 'Beta Edge Facility', flag: '🇮🇳', city: 'Pune', country: 'India', lat: 18.5204, lng: 73.8567, oee: '85.4%', production: '41.2 Mt', sec: '72.1 kWh/t', tsr: '92.1%', capacity: '4.5 Mt/Year', commissioned: '2015', assets: '8 Online', power: '0.85 MW', status: 'Operational', statusClass: 'ok', color: 0x005BA1 },
  gamma: { id: 8, key: 'gamma', name: 'Gamma Sensor Network', flag: '🇮🇳', city: 'Hyderabad', country: 'India', lat: 17.3850, lng: 78.4867, oee: '76.2%', production: '38.5 Mt', sec: '75.4 kWh/t', tsr: '89.5%', capacity: '4.8 Mt/Year', commissioned: '2018', assets: '12 Online', power: '1.10 MW', status: 'Maintenance', statusClass: 'warn', color: 0x005BA1 },
  delta: { id: 5, key: 'delta', name: 'Delta Compute Center', flag: '🇮🇳', city: 'Bengaluru', country: 'India', lat: 12.9716, lng: 77.5946, oee: '91.0%', production: '62.1 Mt', sec: '65.2 kWh/t', tsr: '97.2%', capacity: '6.0 Mt/Year', commissioned: '2019', assets: '22 Online', power: '2.10 MW', status: 'Operational', statusClass: 'ok', color: 0x005BA1 },
  omega: { id: 2, key: 'omega', name: 'Omega Automated Facility', flag: '🇩🇪', city: 'Stuttgart', country: 'Germany', lat: 48.7758, lng: 9.1829, oee: '92.4%', production: '48.9 Mt', sec: '64.1 kWh/t', tsr: '95.1%', capacity: '5.0 Mt/Year', commissioned: '2014', assets: '18 Online', power: '1.86 MW', status: 'Operational', statusClass: 'ok', color: 0x005BA1 },
  sigma: { id: 3, key: 'sigma', name: 'Sigma Robotics Hub', flag: '🇺🇸', city: 'Detroit', country: 'USA', lat: 42.3314, lng: -83.0458, oee: '87.1%', production: '55.4 Mt', sec: '70.5 kWh/t', tsr: '93.8%', capacity: '5.5 Mt/Year', commissioned: '2011', assets: '12 Online', power: '1.45 MW', status: 'Operational', statusClass: 'ok', color: 0x005BA1 },
  zeta: { id: 9, key: 'zeta', name: 'Zeta Smart Factory', flag: '🇦🇪', city: 'Dubai (Jebel Ali)', country: 'UAE', lat: 25.0118, lng: 55.1336, oee: '89.2%', production: '46.8 Mt', sec: '66.3 kWh/t', tsr: '94.6%', capacity: '5.0 Mt/Year', commissioned: '2021', assets: '4 Online', power: '1.32 MW', status: 'Operational', statusClass: 'ok', color: 0x005BA1 },
  eta: { id: 10, key: 'eta', name: 'Eta Precision Works', flag: '🇦🇪', city: 'Abu Dhabi (KIZAD)', country: 'UAE', lat: 24.7660, lng: 54.8070, oee: '86.7%', production: '39.4 Mt', sec: '69.8 kWh/t', tsr: '92.9%', capacity: '4.4 Mt/Year', commissioned: '2022', assets: '5 Online', power: '1.18 MW', status: 'Operational', statusClass: 'ok', color: 0x005BA1 },
  theta: { id: 11, key: 'theta', name: 'Theta Assembly Hub', flag: '🇦🇪', city: 'Sharjah', country: 'UAE', lat: 25.3463, lng: 55.4209, oee: '84.9%', production: '33.1 Mt', sec: '71.2 kWh/t', tsr: '91.4%', capacity: '3.8 Mt/Year', commissioned: '2023', assets: '5 Online', power: '0.96 MW', status: 'Operational', statusClass: 'ok', color: 0x005BA1 }
};

let currentActiveCountry = 'india';
let currentActivePlant = 'alpha';

function selectPlantAndEnter(plantKey) {
  currentActivePlant = plantKey || 'alpha';
  const p = plantConfig[currentActivePlant] || plantConfig.alpha;

  const breadcrumbPlantName = document.getElementById('breadcrumbPlantName');
  const plantBtnLabel = document.getElementById('plantBtnLabel');
  if (breadcrumbPlantName) Flags.fill(breadcrumbPlantName, p.flag, p.name);
  if (plantBtnLabel) Flags.fill(plantBtnLabel, p.flag, p.name);

  // Update tree active states
  document.querySelectorAll('#plantHierarchyTree .tree-row').forEach(r => {
    r.classList.toggle('active', r.dataset.plant === currentActivePlant);
  });

  switchHierarchyLevel('plant');
  loadSceneForPlant(currentActivePlant);
}

/**
 * Opens the country page (js/region-view.js). `plantKey` pre-selects a plant,
 * e.g. when a plant marker on the globe is clicked.
 */
function openRegionView(countryKey, plantKey) {
  currentActiveCountry = countryKey || 'india';
  switchHierarchyLevel('region');
  if (window.RegionView) window.RegionView.open(currentActiveCountry, plantKey);
}

if (window.RegionView) {
  window.RegionView.init({
    countryConfig,
    plantConfig,
    apiJson,
    isSignedIn,
    enterPlant: (plantKey) => selectPlantAndEnter(plantKey),
  });
}
// 3D showroom → back to the country map of this plant (the page with "Enter 3D Showroom")
const showroomBackBtn = document.getElementById('showroomBackBtn');
if (showroomBackBtn) showroomBackBtn.addEventListener('click', () => {
  const country = Object.keys(countryConfig).find(k => countryConfig[k].plants.includes(currentActivePlant)) || currentActiveCountry;
  openRegionView(country, currentActivePlant);
});

// ============================================================================
// LEVEL 1 — 3D GLOBE (globe.gl)
// Textures, colours, arcs/rings and backgrounds are read from
// config/app-config.js via window.AppTheme, so the globe follows light/dark
// mode and works offline (all assets are served from assets/globe/).
// ============================================================================
let myGlobe = null;
let isGlobeInitialized = false;

const GLOBE_FALLBACK = {
  autoRotate: true,
  autoRotateSpeed: 0.5,
  texture: 'assets/globe/earth-blue-marble.jpg',
  bumpMap: 'assets/globe/earth-topology.png',
  atmosphere: '#7CC4FF',
  arcColor: ['rgba(0,91,161,0.9)', 'rgba(13,148,136,0.9)'],
  ringColor: '0, 91, 161',
  hqCountry: 'india',
};

function globeSettings() {
  const fromConfig = window.AppTheme ? window.AppTheme.globe() : {};
  return Object.assign({}, GLOBE_FALLBACK, fromConfig);
}

function buildGlobePin(country) {
  const pin = document.createElement('div');
  pin.className = 'globe-pin';
  const label = document.createElement('div');
  label.className = 'globe-pin__label';
  const flag = document.createElement('span');
  flag.innerHTML = window.Flags ? Flags.html(country.flag) : country.flag;
  const name = document.createElement('span');
  name.textContent = country.name;
  label.append(flag, name);
  const dot = document.createElement('div');
  dot.className = 'globe-pin__dot';
  pin.append(label, dot);
  pin.addEventListener('click', (e) => { e.stopPropagation(); openRegionView(country.key); });
  pin.addEventListener('mouseenter', onSiteHoverStart);
  pin.addEventListener('mouseleave', onSiteHoverEnd);
  return pin;
}

/** Arcs from the HQ country to every other hub ("data links"). */
function globeArcs(cfg) {
  const hq = countryConfig[cfg.hqCountry];
  if (!cfg.showArcs || !hq) return [];
  return Object.values(countryConfig)
    .filter((c) => c.key !== hq.key)
    .map((c) => ({ startLat: hq.lat, startLng: hq.lng, endLat: c.lat, endLng: c.lng }));
}

/** Applies everything that depends on the active theme. Safe to call repeatedly. */
function applyGlobeTheme() {
  if (!myGlobe) return;
  const cfg = globeSettings();
  myGlobe
    .globeImageUrl(cfg.texture)
    .bumpImageUrl(cfg.bumpMap)
    .atmosphereColor(cfg.atmosphere)
    .atmosphereAltitude(0.18)
    .arcsData(globeArcs(cfg))
    .arcColor(() => cfg.arcColor)
    .ringsData(cfg.showRings ? Object.values(countryConfig) : [])
    .ringColor(() => (t) => `rgba(${cfg.ringColor}, ${Math.max(0, 1 - t)})`)
    .pointsData(cfg.showPlants === false ? [] : Object.values(plantConfig))
    .pointColor(plantStatusColor);
  const controls = myGlobe.controls();
  controls.autoRotate = cfg.autoRotate !== false;
  controls.autoRotateSpeed = Number(cfg.autoRotateSpeed) || 0.5;
  applyGlobeBackground();
}

function applyGlobeBackground() {
  const stage = document.getElementById('globeStage');
  if (!stage) return;
  const active = window.AppTheme ? window.AppTheme.getBackground() : 'daylight';
  [...stage.classList].filter((c) => c.startsWith('globe-bg--')).forEach((c) => stage.classList.remove(c));
  stage.classList.add('globe-bg--' + active);
  const credit = document.getElementById('globeCredit');
  if (credit) credit.hidden = active !== 'milky-way';
  document.querySelectorAll('#globeBgPickerMenu .globe-bg-option').forEach((opt) => {
    const on = opt.dataset.bg === active;
    opt.classList.toggle('active', on);
    opt.setAttribute('aria-checked', String(on));
  });
}

function initGlobeBackgroundPicker() {
  const picker = document.getElementById('globeBgPicker');
  const btn = document.getElementById('globeBgPickerBtn');
  const menu = document.getElementById('globeBgPickerMenu');
  const options = (window.AppTheme && window.AppTheme.config.backgrounds) || [];
  if (!picker || !btn || !menu) return;
  if (!options.length) { picker.style.display = 'none'; return; }

  options.forEach(({ id, label }) => {
    const opt = document.createElement('button');
    opt.type = 'button';
    opt.className = 'globe-bg-option';
    opt.dataset.bg = id;
    opt.setAttribute('role', 'menuitemradio');
    const swatch = document.createElement('span');
    swatch.className = 'globe-bg-option__swatch globe-stage globe-bg--' + id;
    const text = document.createElement('span');
    text.textContent = label;
    opt.append(swatch, text);
    opt.addEventListener('click', (e) => {
      e.stopPropagation();
      window.AppTheme.setBackground(id);
      picker.classList.remove('open');
      btn.setAttribute('aria-expanded', 'false');
    });
    menu.appendChild(opt);
  });

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = picker.classList.toggle('open');
    btn.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', () => picker.classList.remove('open'));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') picker.classList.remove('open'); });
}

/** Status → colour for plant markers (follows the active theme). */
function plantStatusColor(plant) {
  const css = window.AppTheme ? window.AppTheme.cssVar : () => '';
  if (plant.statusClass === 'ok') return css('--emerald') || '#1E9E5A';
  if (plant.statusClass === 'warn') return css('--amber') || '#F0A020';
  return css('--rose') || '#E23827';
}

function escapeGlobeText(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

/** Hover card for a plant marker. */
function plantTooltip(plant) {
  return '<div class="globe-plant-tip">'
    + '<div class="globe-plant-tip__name">' + Flags.html(plant.flag) + ' ' + escapeGlobeText(plant.name) + '</div>'
    + '<div class="globe-plant-tip__status"><span class="globe-plant-tip__dot" style="background:' + plantStatusColor(plant) + '"></span>'
    + escapeGlobeText(plant.status) + '</div>'
    + '<div class="globe-plant-tip__grid">'
    + '<span>OEE</span><b>' + escapeGlobeText(plant.oee) + '</b>'
    + '<span>Power</span><b>' + escapeGlobeText(plant.power) + '</b>'
    + '<span>Assets</span><b>' + escapeGlobeText(plant.assets) + '</b>'
    + '</div><div class="globe-plant-tip__hint">Click to open</div></div>';
}

function countryOfPlant(plantKey) {
  return Object.values(countryConfig).find((c) => c.plants.includes(plantKey));
}

/** Clicking a plant marker opens its country view with the plant's panel. */
function openPlantFromGlobe(plant) {
  stopGlobeTour();
  const country = countryOfPlant(plant.key);
  if (!country) return;
  openRegionView(country.key, plant.key);
}

// ---- Hover pause: pointing at a site stops the spin for a while -----------
// Hovering a country pin or plant marker pauses auto-rotation so it can be
// read. If the pointer stays on it longer than `resumeAfterMs`, the globe
// starts spinning again anyway; after the pointer leaves, it resumes after
// `resumeDelayMs`. Settings: globe.hoverPause in config/app-config.js.
let hoverLongTimer = null;
let hoverResumeTimer = null;

function hoverPauseSettings() {
  return Object.assign({ enabled: true, resumeAfterMs: 6000, resumeDelayMs: 1500 }, globeSettings().hoverPause || {});
}

function setGlobeSpin(on) {
  if (!myGlobe || globeTourTimer !== null) return; // the tour controls the camera itself
  const controls = myGlobe.controls();
  controls.autoRotate = on && globeSettings().autoRotate !== false;
  if (!on && controls.enableDamping) {
    // Damping keeps the globe gliding after the spin stops; switch it off for
    // a moment so it halts immediately, then restore it for smooth dragging.
    controls.enableDamping = false;
    setTimeout(() => { controls.enableDamping = true; }, 150);
  }
}

function onSiteHoverStart() {
  const cfg = hoverPauseSettings();
  if (!cfg.enabled || !myGlobe) return;
  clearTimeout(hoverResumeTimer);
  clearTimeout(hoverLongTimer);
  setGlobeSpin(false);
  hoverLongTimer = setTimeout(() => setGlobeSpin(true), Math.max(0, Number(cfg.resumeAfterMs) || 0));
}

function onSiteHoverEnd() {
  const cfg = hoverPauseSettings();
  if (!cfg.enabled || !myGlobe) return;
  clearTimeout(hoverResumeTimer);
  hoverResumeTimer = setTimeout(() => {
    clearTimeout(hoverLongTimer);
    setGlobeSpin(true);
  }, Math.max(0, Number(cfg.resumeDelayMs) || 0));
}

// ---- Guided tour ("control-room mode"): fly between countries ------------
let globeTourTimer = null;
let globeTourIndex = 0;

function globeTourSettings() {
  return Object.assign({ enabled: true, intervalMs: 6000, autoStart: false }, globeSettings().tour || {});
}

function setQuickBarActive(countryKey) {
  document.querySelectorAll('#globeQuickBar .gqb-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.country === countryKey);
  });
}

function globeTourStep() {
  const keys = Object.keys(countryConfig);
  if (!myGlobe || !keys.length) return;
  const c = countryConfig[keys[globeTourIndex % keys.length]];
  globeTourIndex += 1;
  setQuickBarActive(c.key);
  myGlobe.pointOfView({ lat: c.lat, lng: c.lng, altitude: 1.6 }, 2200);
}

function updateTourButton() {
  const btn = document.getElementById('globeTourBtn');
  if (!btn) return;
  const on = globeTourTimer !== null;
  btn.classList.toggle('active', on);
  btn.setAttribute('aria-pressed', String(on));
  btn.querySelector('span').textContent = on ? 'Stop tour' : 'Tour';
}

function startGlobeTour() {
  if (globeTourTimer !== null || !myGlobe) return;
  myGlobe.controls().autoRotate = false;
  globeTourStep();
  globeTourTimer = setInterval(globeTourStep, Math.max(2500, Number(globeTourSettings().intervalMs) || 6000));
  updateTourButton();
}

function stopGlobeTour() {
  if (globeTourTimer === null) return;
  clearInterval(globeTourTimer);
  globeTourTimer = null;
  if (myGlobe) myGlobe.controls().autoRotate = globeSettings().autoRotate !== false;
  updateTourButton();
}

function initGlobeTour() {
  const btn = document.getElementById('globeTourBtn');
  const cfg = globeTourSettings();
  if (!btn) return;
  if (!cfg.enabled) { btn.style.display = 'none'; return; }
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (globeTourTimer === null) startGlobeTour(); else stopGlobeTour();
  });
  // Any manual drag/zoom hands control back to the user.
  myGlobe.controls().addEventListener('start', stopGlobeTour);
  if (cfg.autoStart) startGlobeTour();
}

function init3DGlobe() {
  if (isGlobeInitialized) return;
  const container = document.getElementById('globeCanvasContainer');
  const pinsOverlay = document.getElementById('globePinsOverlay');
  if (!container || typeof Globe === 'undefined') return;

  if (pinsOverlay) pinsOverlay.style.display = 'none'; // globe.gl renders the HTML pins itself

  myGlobe = Globe()(container)
    .backgroundColor('rgba(0,0,0,0)')
    .width(container.clientWidth)
    .height(container.clientHeight)
    .htmlElementsData(Object.values(countryConfig))
    .htmlLat('lat')
    .htmlLng('lng')
    .htmlElement(buildGlobePin)
    .arcStroke(0.6)
    .arcDashLength(0.4)
    .arcDashGap(0.2)
    .arcDashAnimateTime(2600)
    .arcAltitudeAutoScale(0.45)
    .ringLat('lat')
    .ringLng('lng')
    .ringMaxRadius(4)
    .ringPropagationSpeed(1.6)
    .ringRepeatPeriod(1400)
    .pointLat('lat')
    .pointLng('lng')
    .pointAltitude(0.035)
    .pointRadius(0.5)
    .pointResolution(16)
    .pointLabel(plantTooltip)
    .onPointClick(openPlantFromGlobe)
    .onPointHover((plant) => (plant ? onSiteHoverStart() : onSiteHoverEnd()))
    .onGlobeReady(() => window.dispatchEvent(new Event('app:globe-ready')));
  if (myGlobe.renderer) myGlobe.renderer().setPixelRatio(Math.min((window.devicePixelRatio || 1) * (window.EdgeAIFit ? EdgeAIFit.zoom() : 1), 2.5));

  myGlobe.pointOfView({ lat: 20, lng: 78, altitude: 2.5 });
  initGlobeBackgroundPicker();
  initGlobeTour();
  applyGlobeTheme();
  if (window.AppTheme) window.AppTheme.onChange(applyGlobeTheme);

  // Keep the canvas matched to its container (window resize, side panels).
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(resizeGlobeCanvas).observe(container);
  }

  // Quick bar clicks
  document.querySelectorAll('#globeQuickBar .gqb-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const ck = btn.dataset.country;
      if (!ck || !countryConfig[ck] || !myGlobe) return;
      stopGlobeTour();
      document.querySelectorAll('#globeQuickBar .gqb-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const c = countryConfig[ck];
      myGlobe.pointOfView({ lat: c.lat, lng: c.lng, altitude: 1.5 }, 1000);
    });
  });

  isGlobeInitialized = true;
}

function render3DGlobe() {}
function startGlobeLoop() {
  if (!isGlobeInitialized && typeof Globe !== 'undefined') init3DGlobe();
  else if (myGlobe) { myGlobe.resumeAnimation(); resizeGlobeCanvas(); }
}
/** Stops rendering while the globe is hidden (saves GPU/battery). */
function pauseGlobeLoop() {
  stopGlobeTour();
  if (myGlobe) myGlobe.pauseAnimation();
}
function focusPlantOnGlobe() {}
// Existing placeholder (now repurposed)
function updateGlobeCard() {}

function resizeGlobeCanvas() {
  const container = document.getElementById('globeCanvasContainer');
  if (!myGlobe || !container || !container.clientWidth) return;
  myGlobe.width(container.clientWidth).height(container.clientHeight);
  if (myGlobe.renderer) myGlobe.renderer().setPixelRatio(Math.min((window.devicePixelRatio || 1) * (window.EdgeAIFit ? EdgeAIFit.zoom() : 1), 2.5));
}
window.addEventListener('resize', resizeGlobeCanvas);




// Return-to-Map buttons
const navBackToMapBtn = document.getElementById('navBackToMapBtn');
const navGlobalMap = document.getElementById('navGlobalMap');

if (navBackToMapBtn) {
  navBackToMapBtn.addEventListener('click', () => switchHierarchyLevel('map'));
}
if (navGlobalMap) {
  navGlobalMap.addEventListener('click', () => switchHierarchyLevel('map'));
}

// Plant Hierarchy Dropdown in Header
const plantBtn = document.getElementById('plantBtn');
const plantSelect = document.getElementById('plantSelect');
if (plantBtn && plantSelect) {
  plantBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    plantSelect.classList.toggle('open');
  });
  document.addEventListener('click', () => plantSelect.classList.remove('open'));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') plantSelect.classList.remove('open');
  });
}

// ---- Header plant menu ----------------------------------------------------
// Generated from countryConfig/plantConfig; machine counts come from
// GET /api/sites/live each time the menu opens.
function plantMenuEsc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderPlantMenu(live) {
  const tree = document.getElementById('plantHierarchyTree');
  if (!tree) return;
  const liveByKey = {};
  (live || []).forEach((r) => { liveByKey[r.siteKey] = r; });
  const total = Object.keys(plantConfig).length;
  let html = `<li><div class="tree-row${currentHierarchyLevel === 'map' ? ' active' : ''}" data-plant="all">
      <span class="node-dot" style="background:#1E82D0;"></span>
      <span class="node-name">🌐 All Facilities (Global 3D Globe)</span>
      <span class="node-count">${total} Sites</span>
      <button class="tree-enter-btn" data-plant-enter="all" type="button" title="View Global 3D Globe">3D Globe</button></div></li>`;
  Object.values(countryConfig).forEach((c) => {
    html += `<li class="tree-country"><div class="tree-row tree-row--country" data-country="${plantMenuEsc(c.key)}">
        <span class="node-name">${Flags.html(c.flag)} ${plantMenuEsc(c.name)}</span><span class="node-count">${c.plants.length} plant${c.plants.length === 1 ? '' : 's'}</span></div><ul>`;
    c.plants.forEach((key) => {
      const p = plantConfig[key];
      if (!p) return;
      const l = liveByKey[key];
      const count = l && l.live ? `${l.assets.total} machine${l.assets.total === 1 ? '' : 's'}` : 'Empty';
      const isActive = currentHierarchyLevel !== 'map' && key === currentActivePlant;
      html += `<li><div class="tree-row sub-row${isActive ? ' active' : ''}" data-plant="${plantMenuEsc(key)}">
          <span class="node-dot" style="background:${p.statusClass === 'ok' ? 'var(--emerald)' : 'var(--amber)'}"></span>
          <span class="node-name">${plantMenuEsc(p.name)} <small style="color:var(--text-muted)">· ${plantMenuEsc(p.city)}</small></span>
          <span class="node-count" id="treeCount-${plantMenuEsc(key)}">${count}</span>
          <button class="tree-enter-btn" data-plant-enter="${plantMenuEsc(key)}" type="button" title="Enter 3D Plant Showroom">Enter 3D &rarr;</button></div></li>`;
    });
    html += '</ul></li>';
  });
  tree.innerHTML = html;
}

async function refreshPlantMenu() {
  renderPlantMenu(null);
  try { renderPlantMenu(await apiJson('/sites/live')); } catch (e) { /* counts stay generic */ }
}
refreshPlantMenu();
if (plantBtn) plantBtn.addEventListener('click', refreshPlantMenu);

// One handler for the whole menu (rows are re-rendered).
const plantTree = document.getElementById('plantHierarchyTree');
if (plantTree) {
  plantTree.addEventListener('click', (e) => {
    const target = e.target.closest('[data-plant-enter], [data-plant], [data-country]');
    if (!target) return;
    e.stopPropagation();
    const enterKey = target.dataset.plantEnter;
    const rowKey = target.dataset.plant;
    if (enterKey === 'all' || rowKey === 'all') {
      switchHierarchyLevel('map');
      const plantBtnLabel = document.getElementById('plantBtnLabel');
      if (plantBtnLabel) plantBtnLabel.textContent = '🌐 All Facilities';
    } else if (enterKey && plantConfig[enterKey]) {
      selectPlantAndEnter(enterKey); // Enter 3D → that plant's own scene
    } else if (rowKey && plantConfig[rowKey]) {
      const country = countryOfPlant(rowKey); // row → its country page, plant selected
      if (country) openRegionView(country.key, rowKey);
    } else if (target.dataset.country) {
      openRegionView(target.dataset.country);
    }
    if (plantSelect) plantSelect.classList.remove('open');
  });
}

// URL Hash routing & history support
window.addEventListener('hashchange', () => {
  const h = window.location.hash;
  if (h === '#plant' || h === '#showroom') {
    switchHierarchyLevel('plant', false);
  } else {
    switchHierarchyLevel('map', false);
  }
});
window.addEventListener('popstate', (e) => {
  if (e.state && e.state.level === 'plant') {
    switchHierarchyLevel('plant', false);
  } else if (window.location.hash === '#plant') {
    switchHierarchyLevel('plant', false);
  } else {
    switchHierarchyLevel('map', false);
  }
});


// ----------------------------------------------------------------------------
// TwinNav: a small public API so other modules (the assistant) can read where
// the user is and move them around: globe → country → plant → machine.
// ----------------------------------------------------------------------------
function countryOfSite(siteKey) {
  return Object.values(countryConfig).find((c) => c.plants.includes(siteKey)) || null;
}

window.TwinNav = {
  /** { level: 'map' | 'region' | 'plant', country, site, machine } */
  state() {
    const region = window.RegionView && window.RegionView.current ? window.RegionView.current() : {};
    if (currentHierarchyLevel === 'plant') {
      const c = countryOfSite(currentActivePlant);
      return { level: 'plant', country: c ? c.key : null, site: currentActivePlant, machine: selectedNodeName() };
    }
    if (currentHierarchyLevel === 'region') {
      return { level: 'region', country: region.country || currentActiveCountry, site: region.selected || null };
    }
    return { level: 'map', country: null, site: null };
  },
  goGlobal() { switchHierarchyLevel('map'); },
  openCountry(countryKey) { if (countryConfig[countryKey]) openRegionView(countryKey); },
  openSite(siteKey) { const c = countryOfSite(siteKey); if (c) openRegionView(c.key, siteKey); },
  enterSite(siteKey) { if (plantConfig[siteKey]) selectPlantAndEnter(siteKey); },
  /** Opens the machine's plant in 3D and selects the machine (by node id). */
  async focusMachine(siteKey, nodeId) {
    if (currentHierarchyLevel !== 'plant' || currentActivePlant !== siteKey) selectPlantAndEnter(siteKey);
    for (let i = 0; i < 60; i += 1) {
      const node = nodes.find((n) => n.id === nodeId);
      if (node) { selectNode(node, null); return true; }
      await new Promise((r) => setTimeout(r, 200));
    }
    return false;
  },
  /** Configuration state for the assistant: which machine is selected, can this user edit. */
  configState() {
    return { machine: selectedNodeName(), admin: isAdmin(), signedIn: !!currentUser, inPlant: currentHierarchyLevel === 'plant', site: currentActivePlant };
  },
  /** Opens a tab of the selected machine's panel: 'sensors' (Parts tab) or 'thresholds' (Sensors tab). */
  openConfig(tab) {
    const btn = document.querySelector('#adcTabs .adc-tab[data-tab="' + tab + '"]');
    if (!btn || !selected) return false;
    btn.click();
    btn.scrollIntoView({ block: 'nearest' });
    return true;
  },
  /** Selects the first machine in the current plant so its panel can be configured. */
  selectFirstMachine() {
    const node = nodes && nodes[0];
    if (node) { selectNode(node, null); return true; }
    return false;
  },
  signIn() { openAuthModal('signin'); },
};

function selectedNodeName() {
  const node = typeof selected !== 'undefined' && selected ? nodes.find((n) => n === selected || n.id === selected.id) : null;
  return node ? node.name : null;
}

// Initialize starting view: Default to 'map' unless direct hash is '#plant'
if (window.location.hash === '#plant' || window.location.hash === '#showroom') {
  switchHierarchyLevel('plant', false);
} else {
  switchHierarchyLevel('map', false);
}

})(); // end main IIFE

/** '#RRGGBB' → 'rgba(r,g,b,a)'; returns the input unchanged if it isn't a 6-digit hex. */
function hexToRgba(hex, alpha) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex).trim());
  if (!m) return hex;
  return `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${alpha})`;
}

// ============================================================================
// Chart.js theming — fonts and axis/grid colours follow the active theme.
// ============================================================================
function applyChartTheme() {
  if (!window.Chart || !window.AppTheme) return;
  const css = window.AppTheme.cssVar;
  Chart.defaults.font.family = css('--font-body') || "'Inter', sans-serif";
  Chart.defaults.color = css('--text-muted') || '#8792A0';
  const gridColor = css('--panel-border') || 'rgba(0,0,0,0.1)';
  const accent = css('--cyan') || '#005BA1';
  // Datasets without their own colours use the theme accent (lines, bars).
  Chart.defaults.borderColor = accent;
  Chart.defaults.backgroundColor = hexToRgba(accent, 0.35);
  Chart.defaults.scale.grid.color = gridColor;
  Chart.defaults.scale.border.color = gridColor;
  Object.values(Chart.instances || {}).forEach((chart) => {
    Object.values(chart.options.scales || {}).forEach((scale) => {
      if (scale.ticks) scale.ticks.color = Chart.defaults.color;
      if (scale.grid) scale.grid.color = gridColor;
    });
    if (chart.options.plugins && chart.options.plugins.legend && chart.options.plugins.legend.labels) {
      chart.options.plugins.legend.labels.color = Chart.defaults.color;
    }
    chart.update('none');
  });
}
applyChartTheme();
if (window.AppTheme) window.AppTheme.onChange((theme, change) => { if (!change) applyChartTheme(); });

// Esc closes the pop-up window on top (sections, users, configure), like its × button
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || (e.target.closest && e.target.closest('.eai-root'))) return;
  const open = [...document.querySelectorAll('.modal-overlay:not(.hidden)')].pop();
  const x = open && open.querySelector('.modal-close');
  if (x) { e.preventDefault(); x.click(); }
});
