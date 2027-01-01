export function renderHubView() {
  return `
    <section class="hub-hero">
      <div class="container">
        <h1 class="hub-title">MK Village</h1>
      </div>
    </section>

    <main class="main-content">
      <div class="container">
        <div class="hub-grid">
          <button type="button" class="hub-tile is-primary" data-action="enter-module" data-module="mahjong">
            <div>
              <div class="hub-tile-kicker">01 · MAHJONG</div>
              <h2 class="hub-tile-title">麻雀計分</h2>
            </div>
            <span class="hub-tile-action">進入系統 →</span>
          </button>

          <button type="button" class="hub-tile" data-action="enter-module" data-module="lol">
            <div>
              <div class="hub-tile-kicker">02 · LEAGUE OF LEGENDS</div>
              <h2 class="hub-tile-title">英雄聯盟計分</h2>
            </div>
            <span class="hub-tile-action">進入系統 →</span>
          </button>
        </div>
      </div>
    </main>
  `;
}
