/**
 * League of Legends Module Slot
 * Ready to be expanded and combined with the separate LoL scoring branch.
 */
export function renderLolView() {
  return `
    <section class="hero-band">
      <div class="container">
        <div class="hero-top" style="border-bottom: none; padding-bottom: 0;">
          <h1 class="hero-title">英雄聯盟</h1>
          <div class="hero-cta-group">
            <button type="button" class="btn btn-outline-dark" data-action="enter-module" data-module="hub">返回主頁</button>
          </div>
        </div>
      </div>
    </section>

    <main class="main-content">
      <div class="container">
        <section class="editorial-card" style="border-top: 3px solid var(--accent);">
          <h2 class="section-title" style="margin-bottom: 14px;">模組預留位</h2>
          <p style="margin: 0 0 22px; color: var(--text-secondary);">
            此區塊已獨立於 <code>src/modules/lol.js</code>，準備就緒與英雄聯盟計分模組整合。
          </p>
          <button type="button" class="btn btn-primary" data-action="enter-module" data-module="mahjong">前往麻雀計分</button>
        </section>
      </div>
    </main>
  `;
}
