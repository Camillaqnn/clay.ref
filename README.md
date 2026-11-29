# Clay.ref

Quadro de referências visuais infinito, no estilo PureRef, que roda no **computador** e no **celular Android** — direto no navegador ou instalado como app (PWA). Não precisa de servidor nem de conta: as imagens ficam salvas no próprio aparelho e o app funciona offline.

**Acesse:** https://camillaqnn.github.io/clay.ref/

## O que dá para fazer

- Board infinito com zoom e pan suaves
- Adicionar imagens arrastando arquivos, colando (`Ctrl+V`), pelo botão **+** (galeria no celular) ou colando links de imagens
- **Android:** compartilhar imagens de qualquer app (galeria, Pinterest, navegador…) direto para o Clay.ref
- Mover, redimensionar, girar, espelhar, preto e branco, trazer para frente/enviar para trás, duplicar
- Organizar em grade automaticamente e igualar a altura das imagens
- **Agrupar** imagens (elas passam a ser selecionadas e movidas juntas) e **bloquear** imagens no lugar (não são mais selecionadas nem movidas — clique direito ou segurar o dedo nelas → Desbloquear)
- Vários boards, com salvamento automático
- Exportar o board (ou a seleção) como PNG
- Salvar/abrir arquivos `.clayref` para levar um board de um aparelho para outro
- Desfazer/refazer

## Instalar como app

**Android (Chrome):** abra o link → menu ⋮ → **Instalar app** (ou "Adicionar à tela inicial"). Depois de instalado, ele aparece na lista de **Compartilhar** das imagens.

**Computador (Chrome/Edge):** abra o link → ícone de instalar na barra de endereço. Instalado, o app abre arquivos `.clayref` com duplo clique.

## Gestos e atalhos

| Celular | |
|---|---|
| Arrastar no vazio | Mover o board |
| Pinça no vazio | Zoom |
| Arrastar imagem | Mover |
| Pinça em imagem selecionada | Redimensionar / girar |
| Segurar o dedo | Menu de ações |
| Toque duplo no vazio / na imagem | Enquadrar tudo / zoom na imagem |

| Computador | |
|---|---|
| Roda do mouse | Zoom |
| Botão do meio/direito ou Espaço + arrastar | Mover o board |
| Arrastar no vazio | Seleção em caixa (Shift soma) |
| Cantos / bolinha de cima | Redimensionar / girar (Shift = passos de 15°) |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Desfazer / refazer |
| `Ctrl+A` `Ctrl+D` `Ctrl+C` `Del` | Selecionar tudo, duplicar, copiar imagem, excluir |
| `F` `1` `P` `H` `G` `[` `]` | Enquadrar, zoom 100%, organizar, espelhar, P&B, trás, frente |
| `Ctrl+G` / `Ctrl+Shift+G` | Agrupar / desagrupar (Alt+clique pega só um item do grupo) |
| `L` / `Shift+L` | Bloquear no board / desbloquear tudo |
| `Ctrl+S` / `Ctrl+O` | Salvar / abrir `.clayref` |

## Publicar (GitHub Pages)

O app é só HTML/CSS/JS estático, sem build. Para colocar no ar:
**Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch: `main` / `(root)` → Save.**
Em um ou dois minutos ele fica disponível no endereço acima.

## Estrutura

```
index.html            página do app
app.css               estilos
app.js                toda a lógica (canvas, gestos, boards, IndexedDB)
sw.js                 service worker (offline + receber compartilhamentos)
manifest.webmanifest  instalação como app / share target
icons/                ícones
```

Ao mudar arquivos do app, aumente `VERSION` em `sw.js` para renovar o cache offline.
