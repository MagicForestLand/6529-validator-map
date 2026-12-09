let instanceCount = 0;

export function mapTemplate() {
  const prefix = `vmap-${++instanceCount}-`;
  const id = (value) => `${prefix}${value}`;

  return {
    prefix,
    html: `
      <section class="validator-network-map" aria-labelledby="${id('network-map-title')}">
        <header class="network-map-head">
          <div>
            <span class="network-map-kicker" id="${id('network-map-kicker')}">6529 NETWORK · LIVE GLOBAL MAP</span>
            <h2 id="${id('network-map-title')}">The magic of network.</h2>
          </div>
          <div class="network-map-status" id="${id('network-map-status')}" data-state="loading" role="status" aria-live="polite"><i aria-hidden="true"></i><span>Loading public network view</span></div>
        </header>
        <div class="network-map-layout">
          <article class="network-map-panel">
            <div class="network-map-toolbar">
              <div class="network-map-modes" role="group" aria-label="Map measurement">
                <button type="button" class="active" data-network-map-mode="validators" aria-pressed="true">Validators</button>
                <button type="button" data-network-map-mode="tdh" aria-pressed="false">TDH</button>
                <button type="button" data-network-map-mode="activity" aria-pressed="false">Participation</button>
                <button type="button" data-network-map-mode="signing" aria-pressed="false">Signing</button>
              </div>
              <div class="network-map-zoom" role="group" aria-label="Map zoom controls">
                <button type="button" data-network-map-zoom="out" aria-label="Zoom out">−</button>
                <button type="button" data-network-map-zoom="reset" aria-label="Reset map zoom">1×</button>
                <button type="button" data-network-map-zoom="in" aria-label="Zoom in">+</button>
              </div>
            </div>
            <div class="network-map-stage">
              <svg id="${id('network-map-graphic')}" viewBox="0 0 1000 440" role="img" aria-label="Loading the 6529 validator network map" aria-description="Double-click or double-tap to return to the full world view" preserveAspectRatio="xMidYMid meet"></svg>
              <span class="network-map-freshness" id="${id('network-map-freshness')}">Waiting for the latest roster</span>
            </div>
            <div class="network-map-tooltip" id="${id('network-map-tooltip')}" role="tooltip" aria-hidden="true" hidden></div>
            <div class="network-density-legend" aria-label="Map colour legend">
              <div id="${id('network-density-standard')}"><strong id="${id('network-density-label')}">Machines represented by each cell</strong><span><i class="density-one" aria-hidden="true"></i>1</span><span><i class="density-low" aria-hidden="true"></i>2–4</span><span><i class="density-medium" aria-hidden="true"></i>5–9</span><span><i class="density-high" aria-hidden="true"></i>10+</span><span><i class="density-unknown" aria-hidden="true"></i>Location not declared</span><span><i class="density-home" aria-hidden="true"></i><span id="${id('network-map-local-validator')}">This validator</span></span></div>
              <div class="network-metric-legend" id="${id('network-tdh-legend')}" hidden><strong>TDH per node · logarithmic scale</strong><span id="${id('network-tdh-min')}">0</span><i class="tdh-gradient" aria-hidden="true"></i><span id="${id('network-tdh-max')}">—</span></div>
              <div class="network-metric-legend" id="${id('network-uptime-legend')}" hidden><strong id="${id('network-activity-title')}">Consensus participation · observed range</strong><span id="${id('network-activity-min')}">—</span><i class="uptime-gradient" aria-hidden="true"></i><span id="${id('network-activity-max')}">—</span><span id="${id('network-activity-none')}"><i class="uptime-none" aria-hidden="true"></i>No recorded work</span></div>
              <div class="network-metric-legend" id="${id('network-signing-legend')}" hidden><strong id="${id('network-signing-title')}">Daily signing reliability · observed range</strong><span id="${id('network-signing-min')}">—</span><i class="uptime-gradient" aria-hidden="true"></i><span id="${id('network-signing-max')}">—</span><span id="${id('network-signing-none')}"><i class="uptime-none" aria-hidden="true"></i><span id="${id('network-signing-none-label')}">No finished day yet</span></span></div>
            </div>
            <div class="network-map-timeline" id="${id('network-map-timeline')}" hidden>
              <button type="button" id="${id('network-map-timeline-play')}" aria-label="Play network growth timeline" aria-pressed="false"><span aria-hidden="true"><svg viewBox="0 0 18 17" focusable="false"><path class="play-shape" d="M4.8 2.4C3.9 1.85 3 2.5 3 3.55v9.9c0 1.05.9 1.7 1.8 1.15l8.4-4.85Q15 8.5 13.2 7.25Z"></path><path class="pause-shape" d="M4 3c0-.7.55-1.25 1.25-1.25h.5C6.45 1.75 7 2.3 7 3v11c0 .7-.55 1.25-1.25 1.25h-.5C4.55 15.25 4 14.7 4 14Zm7 0c0-.7.55-1.25 1.25-1.25h.5C13.45 1.75 14 2.3 14 3v11c0 .7-.55 1.25-1.25 1.25h-.5C11.55 15.25 11 14.7 11 14Z"></path></svg></span></button>
              <div class="network-map-timeline-reading"><strong id="${id('network-map-timeline-date')}">—</strong></div>
              <input type="range" id="${id('network-map-timeline-range')}" min="0" max="0" step="1" value="0" aria-label="Network roster history by date">
            </div>
          </article>
          <aside class="network-map-details" aria-label="Network geography totals">
            <div class="network-map-summary">
              <div><span id="${id('network-map-label-machines')}">Machines</span><strong id="${id('network-map-machines')}">—</strong></div>
              <div><span id="${id('network-map-label-accounts')}">Accounts</span><strong id="${id('network-map-accounts')}">—</strong></div>
              <div><span id="${id('network-map-label-declared')}">Declared</span><strong id="${id('network-map-declared')}">—</strong></div>
              <div><span id="${id('network-map-label-countries')}">Countries</span><strong id="${id('network-map-countries')}">—</strong></div>
            </div>
            <ol class="network-continent-list" id="${id('network-continent-list')}" aria-label="Continents by validator count"><li class="network-map-loading">Reading the network roster…</li></ol>
            <p class="network-map-unknown" id="${id('network-map-unknown')}">Unknown locations are kept separate, never guessed.</p>
          </aside>
        </div>
      </section>`,
  };
}
