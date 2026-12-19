/* 3D Studio: rigged GLB avatar wearing GLB garments, camera views, zoom and inventory (scripts/three/studio3D.js). */
export default function Studio3D() {
  return (
    <>
    <section className="band dark studio" id="sec-studio" aria-label="AD STYLES 3D Studio">
      <div className="wrap">
        <div className="st-head">
          <div>
            <p className="eyebrow rv">3D Studio</p>
            <h2 className="h2 st-h2 rv" style={{ '--i': '1' }}>Try it on, <em>piece by piece.</em></h2>
          </div>
          <p className="lead rv" style={{ '--i': '2' }}>Pick a shirt, trousers and shoes from the inventory and see them on the model. Turn him around, zoom in, then add the whole outfit to your bag.</p>
        </div>
    
        <div className="st-app" id="st-app" data-state="idle">
          <div className="st-stage" id="st-stage">
            <canvas id="st-canvas" tabIndex="0" aria-label="3D model. Drag to rotate."></canvas>
    
            <div className="st-views" role="group" aria-label="Camera view">
              <button type="button" data-view="0" aria-pressed="true">Front</button>{' '}
              <button type="button" data-view="90" aria-pressed="false">Left</button>{' '}
              <button type="button" data-view="180" aria-pressed="false">Back</button>{' '}
              <button type="button" data-view="270" aria-pressed="false">Right</button>{' '}
              <button type="button" id="st-spin" aria-pressed="false" title="Turn the model around slowly">360&deg;</button>
            </div>
            <div className="st-zoom" role="group" aria-label="Zoom">
              <button type="button" id="st-zin" aria-label="Zoom in">+</button>{' '}
              <button type="button" id="st-zout" aria-label="Zoom out">&minus;</button>{' '}
              <button type="button" id="st-reset" aria-label="Show full body">Full</button>
            </div>
            <p className="st-hint">Drag to turn &middot; <span className="d">Ctrl + scroll or </span><span className="m">pinch or </span>+ / &minus; to zoom</p>
            <p className="st-badge" id="st-badge" hidden>Preview: your own files</p>
    
            <div className="st-note n-load" role="status"><div className="st-card"><h3>Loading the studio</h3><div className="st-bar"><i id="st-bar"></i></div><p id="st-loadtx">Starting the 3D view</p></div></div>
            <div className="st-note n-none"><div className="st-card">
              <h3>The 3D model is not added yet</h3>
              <p>This studio shows a real rigged 3D avatar with real 3D garments. The avatar file <code>assets/models/avatar.glb</code> is not on the site yet, so nothing is drawn here in its place.</p>
              <p>You can still pick products and add them to your bag. To preview your own avatar file now:</p>
              <button type="button" className="btn" id="st-pick-av">Choose avatar .glb</button>
            </div></div>
            <div className="st-note n-err" role="alert"><div className="st-card"><h3>The 3D view could not start</h3><p id="st-errtx">Something went wrong while loading.</p><button type="button" className="btn" id="st-retry">Try again</button></div></div>
            <div className="st-note n-gl"><div className="st-card"><h3>3D is not available here</h3><p>This browser or device cannot run WebGL, which the 3D view needs. Try another browser. The shop above works as usual.</p></div></div>
            <input className="st-file" type="file" id="st-file-av" accept=".glb,model/gltf-binary" aria-label="Choose avatar GLB file" />{' '}
            <input className="st-file" type="file" id="st-file-gm" accept=".glb,model/gltf-binary" multiple aria-label="Choose garment GLB files" />
          </div>
    
          <aside className="st-panel" aria-label="Clothing inventory">
            <div className="st-main" id="st-main">
             <div className="st-scroll">
              <div className="st-top"><h3>Inventory</h3><span className="st-tools"><button type="button" className="st-link" id="st-pick-gm" hidden>Add garment .glb files</button><button type="button" className="st-link" id="st-clear">Remove all</button></span></div>
              <div className="st-grid" id="st-grid" role="group" aria-label="Products"></div>
              <p className="st-sub">Tap to wear &middot; tap again to take off</p>
              <div className="st-detail" id="st-detail"></div>
             </div>
              <div className="st-fit" id="st-fit"></div>
            </div>
            <div className="st-tabs" id="st-tabs" role="tablist" aria-label="Clothing category" aria-orientation="vertical"></div>
          </aside>
        </div>
      </div>
    </section>
    </>
  )
}
