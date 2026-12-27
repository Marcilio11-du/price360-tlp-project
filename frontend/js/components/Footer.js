/**
 * @file components/Footer.js
 * @description Rodapé da página inicial.
 */

export class Footer {
  render() {
    return `
      <footer class="footer">
        <div class="footer__inner container">
          <p class="footer__about"><strong>Xé Preço</strong> Compara preços de lojas em Angola.</p>
          <nav class="footer__links" aria-label="Rodapé">
            <a href="#/produtos">Produtos</a>
            <a href="#/lista">Listas</a>
            <a href="#/alertas">Alertas de preço</a>
          </nav>
          <p class="footer__credits">© ${new Date().getFullYear()} Anselmo Gomes, Marcílio Domingos, Neil Dias</p>
        </div>
      </footer>`;
  }

  init(container) {
    container.innerHTML = this.render();
  }
}
