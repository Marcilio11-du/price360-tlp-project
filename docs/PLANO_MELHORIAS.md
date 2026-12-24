# Plano de melhorias do Xé Preço

Estado: **fases 0 a 6 implementadas em ramos próprios, por rever**. Medições feitas em
24/12/2026, antes da implementação.

Objectivo: uma interface mais simples, mais lojas, e uma comparação que mostra as
**3 melhores lojas** de cada produto com uma **recomendação explicada**.

Cada fase tem um agente, um ramo e um PR. Nenhum PR é aberto sem aprovação.

## O que foi encontrado

1. **O matching entre lojas quase não funciona.** Numa amostra ao vivo de
   telemóveis da NCR e da Buitanda, 9 combinações de modelo e armazenamento
   existiam nas duas lojas. `areSameProduct` não juntou nenhuma. As 9 são um
   limite superior: o Galaxy A36, por exemplo, tem 6 GB numa loja e 8 GB na outra.
   Sem corrigir isto, o top 3 mostra quase sempre uma só loja.
2. **O matching só compara dentro da mesma categoria.** O scraper da NCR não envia
   categoria, por isso tudo cai em "Tecnologia"; a Buitanda usa as suas próprias
   categorias ("Samsung", "Smartphone").
3. **O stock não é fiável.** A NCR devolve `AvailableQuantity`, mas o scraper
   ignora-o. `DatabaseUpsert` grava sempre pelo menos 1. Um produto esgotado
   deixa de ser actualizado e continua "Disponível" com o preço antigo.
4. **Falhas de scraping passam por sucesso.** `searchProduct` devolve `[]` quando
   a loja bloqueia ou falha, e o pipeline conta a loja como processada.
5. **A limpeza mensal apaga histórico.** `cleanOldData` faz `DELETE` em
   `Produto_Loja`, e `Historico_Preco` é apagado em cascata.
6. **A cobertura da NCR é parcial.** Sem `_from`/`_to`, a API devolve só a
   primeira página de resultados.
7. **Faltam controlos de acesso** em várias rotas de escrita da API.
8. **Não há testes.** `npm test` termina com erro por definição.

## Lojas

O ficheiro `LOJAS.txt` indica NCR Angola, SISTEC e ELETROPANGA. As restantes
são candidatas encontradas na pesquisa.

| Loja | Plataforma | Resultado da sonda | Decisão proposta |
|---|---|---|---|
| NCR Angola | VTEX | API pública responde | Manter; corrigir stock, categoria e paginação |
| Buitanda | API própria | Responde | Manter |
| BestMarket | WooCommerce | Store API responde, com timeouts ocasionais | **Adicionar primeiro**: reutiliza `WooCommerceRestScraper` |
| iTec | CS-Cart | Site responde; a Store API dá 404 | **Reescrever**: o scraper actual assume WooCommerce. O `robots.txt` proíbe a pesquisa, por isso usar o sitemap |
| iShop Angola | PrestaShop | HTML de pesquisa responde | Adicionar, depois de rever o `robots.txt` completo |
| SISTEC | Nuxt com WooCommerce por trás | API devolve 401 `Assinatura inválida ou expirada` | Pedir autorização à loja. Não falsificar a assinatura |
| ELETROPANGA (`electropanga.com`) | Desconhecida | 403, challenge Cloudflare | Pedir autorização à loja. Não contornar o challenge |
| MultiTek | WooCommerce | 403, challenge Cloudflare | Desactivar até haver autorização |
| Baobabay, Kikolo, Angoshop | Por confirmar | Sites respondem | Avaliar numa segunda ronda |

O endereço da ELETROPANGA foi deduzido do nome e precisa de confirmação.

## Top 3 e recomendação

O sistema escolhe até 3 ofertas elegíveis e destaca uma como **Recomendada**.

Uma oferta é elegível se tiver stock, preço válido e actualização nas últimas 48 horas.

| Critério | Peso proposto | Cálculo |
|---|---|---|
| Preço | 60% | `preço mínimo / preço da oferta` |
| Avaliação da loja | 15% | Média de `Avaliacao_Loja`, só com 3 ou mais avaliações |
| Actualidade do preço | 15% | 1 para acabado de actualizar, 0 às 48 horas |
| Proximidade | 10% | Loja no município preferencial do utilizador |

Regras:

- Um critério sem dados sai do cálculo e os pesos restantes são reajustados.
- Em caso de empate, ganha o preço mais baixo.
- O top 3 é ordenado por preço. A recomendada pode não ser a mais barata, e a
  interface diz porquê: "Mais 2.000 Kz, mas com melhor avaliação".
- Com uma só oferta não há recomendação: mostra-se "Disponível numa loja".
- Garantia e custo de entrega ficam de fora: hoje não temos esses dados.

Resposta proposta de `GET /api/v1/products/:id/compare`, acrescentando campos
sem remover os actuais:

```json
{
  "top_ofertas": [
    {
      "id_loja": 7,
      "loja_nome": "Loja A",
      "preco": 295990,
      "recomendada": true,
      "pontuacao": 0.94,
      "motivos": ["Preço mais baixo", "Actualizado há 3 horas"]
    }
  ],
  "total_ofertas": 4
}
```

## Fases

### Fase 0: base segura

- **Ramo:** `fix/base-segura`. **Depende de:** nada.
- **Âmbito:** autenticação e autorização nas rotas de escrita; testes com
  `node:test`; `npm test` funcional.
- **Aceitação:** um pedido sem token recebe 401 e um utilizador comum recebe 403
  nas rotas de administração; nenhum utilizador consegue alterar o próprio `role`.

### Fase 1: qualidade dos dados e matching

- **Ramo:** `feat/matching-produtos`. **Depende de:** fase 0.
- **Ficheiros:** `src/utils/productMatching.js`, `src/scrapers/pipeline/`,
  `src/scrapers/stores/NcrScraper.js`.
- **Âmbito:** extrair marca, modelo, RAM, armazenamento e cor; usar SKU ou
  referência quando existir; mapear categorias das lojas para categorias nossas;
  descodificar entidades HTML; gravar stock real; distinguir "sem resultados" de
  "falhou"; substituir o `DELETE` por `deleted_at`.
- **Aceitação:** conjunto de pares reais etiquetados à mão, com **zero junções
  erradas** e pelo menos 80% dos pares correctos encontrados. 6 GB e 8 GB nunca
  se juntam.
- **Cuidado:** alterar produtos já gravados exige cópia de segurança e simulação
  prévia do script de junção.

### Fase 2: mais lojas

- **Ramo:** `feat/novas-lojas`. **Depende de:** fase 1.
- **Ficheiros:** `src/scrapers/stores/`, `src/scrapers/base/`.
- **Âmbito:** BestMarket, iTec e iShop, por esta ordem. SISTEC e ELETROPANGA
  entram quando houver autorização.
- **Aceitação:** cada loja tem testes com respostas gravadas, respeita o
  `robots.txt` e uma falha sua não afecta as outras.

### Fase 3: API do top 3

- **Ramo:** `feat/top3-recomendacao`. **Depende de:** fase 1. Pode correr em
  paralelo com a fase 2.
- **Ficheiros:** `src/models/priceComparisonModel.js` e um módulo novo com a
  pontuação como função pura.
- **Aceitação:** testes para 0, 1, 2, 3 e mais ofertas, empates, ofertas antigas,
  sem stock e lojas sem avaliações. Os campos actuais da API mantêm-se.

### Fase 4: interface

- **Ramo:** `feat/ui-simplificada`. **Depende de:** fase 3.
- **Ficheiros:** `frontend/`.
- **Âmbito:**
  - **Início:** pesquisa em destaque, categorias e produtos com mais lojas.
    Sai a secção "Sobre", que repete os números do topo e a mensagem de
    pesquisar e comparar; saem também as partículas e o carrossel.
  - **Cartão de produto:** imagem, nome, preço mínimo e número de lojas. Sai a
    descrição, que nos produtos vindos do scraping é igual ao nome.
  - **Detalhe:** top 3 no primeiro ecrã, com a recomendada em destaque e o
    motivo. Restantes ofertas atrás de "Ver todas".
  - **Estilos:** usar os tokens de `main.css`; hoje há 83 cores hexadecimais
    diferentes no CSS.
- **Aceitação:** maquete aprovada antes do código; funciona a 360 px de largura e
  por teclado; estados de carregamento, vazio e erro em todas as páginas.

### Fase 5: fluxos

- **Ramo:** `feat/fluxos`. **Depende de:** fase 4.
- **Âmbito:** pesquisar, comparar e ir à loja sem criar conta; pedir conta só ao
  guardar e voltar depois à acção interrompida; juntar listas, favoritos e
  alertas numa só área; mostrar os favoritos também no menu de desktop; listas
  de compras a usar a mesma lógica de recomendação.
- **Aceitação:** da pesquisa ao link da loja em 3 cliques ou menos.

### Fase 6: motor de scraping em Go

- **Ramo:** `feat/motor-go`. **Depende de:** fases 1 e 2.
- **Desenho:** [motor-scraping-go.md](motor-scraping-go.md).

## Ordem

```
Fase 0 -> Fase 1 -> Fase 2 -> Fase 6
              \---> Fase 3 -> Fase 4 -> Fase 5
```

## Instruções comuns para cada agente

- Partir de `main` actualizado e tocar só nos ficheiros da sua fase.
- Entregar com testes a passar e um resumo do que mudou e do que ficou por fazer.
- Não abrir PR nem fazer push sem aprovação.
- Nunca inventar preços, lojas ou avaliações, nem em dados de exemplo visíveis.

## Decisões em aberto

1. Os pesos da recomendação estão certos?
2. Quem contacta a SISTEC e a ELETROPANGA para pedir autorização?
3. O foco é só tecnologia e electrodomésticos, ou também supermercado?
4. Cores diferentes do mesmo telemóvel são um produto ou vários? Proposta: um
   produto, com a cor indicada em cada oferta.
