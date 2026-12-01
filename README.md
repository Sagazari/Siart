# Siart

Plataforma de IA para engenharia de software: chat com streaming, projeto de arquivos, editor, prévia isolada, exportação (ZIP e PDF) e agente com ferramentas. A chave da Groq fica só no servidor. Sem dependências externas: usa apenas Node 20+.

## Rodar localmente

```bash
cp .env.example .env        # preencha GROQ_API_KEY
node --env-file=.env src/server.js
# abra http://localhost:3000
npm test                    # testes automatizados, sem rede externa
```

## Níveis de IA

| Nível | Para quê | Esforço de raciocínio | Tokens | Ferramentas de projeto |
|---|---|---|---|---|
| **Absoluty GTI 1.2** | Absoluty Grand Technical Intelligence: maior capacidade de raciocínio e ferramentas para tarefas complexas. | alto | 8192 | sim |
| **Moyenne 1** | Equilíbrio entre qualidade e velocidade. É o padrão. | médio | 4096 | sim |
| **Basse 0.1** | Rápida e simples, boa para conversa. Fraca em tarefas complexas. | baixo | 2048 | não (`TIER_BASSE_TOOLS=1` liga) |

Cada nível tem uma **cadeia de provedores** tentada na ordem. Padrões (IDs conferidos nas documentações em 24/11/2026):

- **Absoluty:** Gemini `gemini-3.1-pro-preview` → Gemini `gemini-2.5-pro` → Groq `openai/gpt-oss-120b` → OpenRouter `qwen/qwen3-coder:free`
- **Moyenne:** Groq `openai/gpt-oss-120b` → Gemini `gemini-3.8-flash` → `gemini-3.6-flash` → `gemini-2.5-flash` → OpenRouter `openai/gpt-oss-120b:free`
- **Basse:** Groq `openai/gpt-oss-20b` → Gemini `gemini-3.5-flash-lite` → `gemini-3.6-flash` → `gemini-2.5-flash-lite` → OpenRouter `openai/gpt-oss-20b:free`

Só entram na cadeia os provedores com chave configurada. Com **apenas a chave da Groq**, os três níveis funcionam, mas Absoluty usa `gpt-oss-120b` com esforço alto, Moyenne a mesma com esforço médio e Basse usa `gpt-oss-20b`. Catálogos de modelos mudam rápido: ajuste com `TIER_ABSOLUTY`, `TIER_MOYENNE` e `TIER_BASSE` (formato `provedor:modelo,provedor:modelo`). Ao iniciar, o servidor avisa no log quando um modelo configurado não aparece na lista do provedor.

### Como funciona o fallback

- Troca para o próximo provedor se o atual retornar erro (429, 5xx, 401/403, 402, 404, 400), não começar a responder no prazo (20 a 60 s conforme o nível), ou devolver resposta vazia. O usuário vê um aviso como "Gemini atingiu o limite de uso. Usando Mistral." e, em cada resposta, qual nível e provedor responderam.
- **Só troca antes de a resposta começar.** Se a conexão cair no meio do texto, a resposta termina com erro, para não duplicar texto.
- Provedor que falhou fica em pausa por um tempo (30 s para limite e instabilidade, 10 min para chave inválida ou sem créditos) e é pulado nas próximas mensagens. Se todos estiverem em pausa, tenta mesmo assim. Cada tarefa tem no máximo quatro rodadas de ferramentas; chamadas idênticas de alteração são ignoradas para impedir repetição infinita.
- Se o provedor rejeitar o tool calling (400), a Siart refaz a chamada só com texto.
- Se todos falharem: mensagem "Nenhum provedor de IA conseguiu responder agora", com os motivos de cada um, sem detalhes internos.
- Os IDs das chamadas de ferramenta são gerados pelo servidor (9 caracteres alfanuméricos), então uma tarefa com ferramentas pode trocar de provedor no meio.

## Limites

- **Conversas salvas:** `MAX_CONVERSATIONS` (padrão 30). Ao atingir, criar outra pede confirmação para excluir a mais antiga. As conversas ficam no navegador, então esse limite **não é imposto pelo servidor**; quem edita o armazenamento do navegador consegue contorná-lo.
- **Mensagens por conversa:** `MAX_MESSAGES_PER_CONVERSATION` (padrão 40, máximo 200). Imposto no cliente (campo bloqueado, aviso de "restam N trocas") e **também no servidor** (HTTP 400).
- Outros controles de custo: rate limit por IP (`RATE_LIMIT_MAX`), `ACCESS_CODE` e tokens máximos por nível. Não existe cota diária por usuário.

## Variáveis de ambiente

| Variável | Obrigatória | Padrão | Uso |
|---|---|---|---|
| `GROQ_API_KEY`, `GEMINI_API_KEY` + opcional `GEMINI_API_KEY_2` (ou `GOOGLE_API_KEY`), `OPENROUTER_API_KEY`, `SAMBANOVA_API_KEY`, `SAMBANOVA_API_KEY` | pelo menos uma | – | chaves secretas; nunca vão ao navegador nem aos logs |
| `ACCESS_CODE` | recomendada | – | senha do site. Sem ela, qualquer pessoa com o link usa suas cotas |
| `DEFAULT_TIER` | não | `moyenne` | nível inicial |
| `TIER_ABSOLUTY` / `TIER_MOYENNE` / `TIER_BASSE` | não | ver acima | cadeia de modelos do nível |
| `TIER_<NÍVEL>_TOOLS`, `TIER_<NÍVEL>_FIRST_BYTE_MS` | não | por nível | liga/desliga ferramentas; prazo até o primeiro byte |
| `MAX_CONVERSATIONS`, `MAX_MESSAGES_PER_CONVERSATION` | não | `30`, `40` | limites acima |
| `GROQ_BASE_URL`, `GEMINI_BASE_URL`, `OPENROUTER_BASE_URL`, `SAMBANOVA_BASE_URL` | não | URLs oficiais | só para testes ou proxies |
| `DATA_DIR` | não | `./data` | onde ficam os arquivos dos projetos |
| `PORT` | não | `3000` | o Render define sozinho |
| `TRUST_PROXY` | não | desligado | `1` no Render, para o rate limit enxergar o IP real e o cookie sair `Secure` |
| `TOOLS_ENABLED` | não | ligado | `0` desliga as ferramentas (só chat) |
| `MAX_TOOL_STEPS` | não | `4` (máximo rígido) | rodadas de ferramentas por mensagem |
| `RETENTION_DAYS` | não | `30` | apaga projetos sem uso após N dias |
| `ALLOWED_ORIGIN` | não | – | só se o frontend ficar em outro domínio |
| `RATE_LIMIT_MAX` / `API_RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS` | não | `20` / `240` / `60000` | chat e demais rotas, por IP |
| `UPSTREAM_TIMEOUT_MS` | não | `180000` | tempo máximo total de uma resposta |

A variável `GROQ_MODEL` da versão anterior não existe mais: use `TIER_*`.

## Deploy no Render

1. Suba esta pasta para um repositório no GitHub (o `.gitignore` já exclui `.env` e `data/`).
2. No Render: **New → Blueprint** apontando para o repositório (usa o `render.yaml`), ou crie um **Web Service** com Build `npm install`, Start `npm start`, Health Check `/health`.
3. Em **Environment**, preencha ao menos uma chave de IA (`GROQ_API_KEY`, `GEMINI_API_KEY` (e opcional `GEMINI_API_KEY_2`) ou `SAMBANOVA_API_KEY`) e o `ACCESS_CODE`.
4. Abra a URL. Se aparecer o aviso vermelho sobre chaves, nenhuma chave foi lida.

**Atenção ao plano gratuito:** o disco local é apagado a cada reinício e deploy, então os arquivos dos projetos somem. Para persistir, use um plano pago com disco (veja o bloco comentado no `render.yaml`). O serviço gratuito também hiberna sem uso.

## O que está implementado

- **Chat:** streaming SSE com eventos estruturados (`task.started`, `message.delta`, `tool.started`, `tool.completed`, `tool.failed`, `message.completed`, `task.completed`, `task.failed`), botão de parar, Markdown seguro, cópia de código.
- **Projeto:** arquivos de texto (limites: 200 arquivos, 512 KB cada, 5 MB no total), pastas, renomear, excluir, enviar arquivos de texto, exportar ZIP, histórico de alterações com cópias das versões anteriores, retenção automática.
- **Editor:** abas, indicador de alterações não salvas, Ctrl/Cmd+S.
- **Prévia:** HTML/CSS/JS em iframe isolado (`sandbox`, sem acesso à origem da Siart, URL com token), tamanhos total/tablet/celular, aviso de prévia desatualizada.
- **Documentos:** TXT, MD, CSV, JSON, HTML etc. como arquivos de texto; PDF de texto gerado pela ferramenta `generate_pdf`.
- **Agente:** a Siart lista, lê, grava, edita por patch, cria pastas, renomeia e gera PDF. Não exclui arquivos nem executa código. Se o provedor rejeitar tool calling, segue só com texto.
- **Segurança:** validação de entrada, rate limit, CSP, bloqueio de origem externa, proteção contra path traversal e links simbólicos, isolamento por cliente, código de acesso opcional, logs sem segredos. Ver `PRIVACY.md`.

## Limitações conhecidas

- **Sem contas de usuário.** Cada navegador recebe um identificador em cookie; limpar cookies perde o acesso aos arquivos. `ACCESS_CODE` é uma senha única compartilhada, não um sistema de login.
- **Editor simples (textarea).** Não é o Monaco: não tem realce de sintaxe nem autocompletar. Trocar exige carregar o Monaco de uma CDN ou hospedá-lo e ajustar a CSP.
- **Sem execução de código, testes ou terminal.** A prévia é só para HTML estático e JavaScript de navegador.
- **Anexos limitados:** imagens são redimensionadas e enviadas para análise via Gemini; arquivos de texto/código suportados podem ser anexados. ZIP, PDF e documentos Office não são interpretados nesta versão.
- **Sem banco de dados:** o histórico de conversas fica no navegador e, com login por conta, em arquivos JSON em `DATA_DIR/chats/`. No plano gratuito do Render o disco é apagado a cada reinício: sem um disco persistente (veja `render.yaml`) as contas, os planos e as conversas do servidor também se perdem.
- **Rate limit em memória:** vale para uma instância só.
- Não foi testado com Groq, Gemini, SambaNova ou OpenRouter reais nem em navegador real neste ambiente; os testes usam provedores simulados. Gemini e OpenRouter podem diferir em detalhes do streaming de tool calls; se algum falhar, o log mostra `provider_failed` e a Siart passa ao próximo.
- Gemini 2.5 Pro e outros modelos podem exigir faturamento ativo na conta; sem ele, o provedor retorna 429 ou 403 e a Siart troca.


## Diagnóstico de provedores

- OpenRouter não faz parte das cadeias padrão. Ele pode ser reativado manualmente por `TIER_*`, mas confirme antes se o modelo escolhido está disponível no seu plano. Para Gemini, `GEMINI_API_KEY_2` permite uma segunda chave/projeto: se a primeira falhar por autenticação ou limite, a Siart tenta a segunda.
- OpenRouter: use `OPENROUTER_API_KEY` válida. Modelos gratuitos têm limites próprios de requisições e podem ficar temporariamente indisponíveis.
- Para conferir o motivo exato de uma falha, abra **Render → serviço Siart → Logs** e procure `provider_failed`; o log inclui provedor, modelo, status HTTP e mensagem retornada pelo gateway, sem registrar a chave secreta.


## Siart AI 1.3.0 — interface e experiência

- Interface monocromática em preto, branco e cinza. A única animação de gradiente é o texto de atividade durante a execução; o status não recebe painel ou fundo colorido.
- Cache-busting da folha de estilos e do JavaScript para que novas publicações não reutilizem os assets antigos.
- Etapas de execução exibidas como texto simples e cartões de arquivos com ações de download e prévia HTML.
- Sugestões rápidas para explicações, resumos, quizzes, planos de estudo e criação de sites.
- Títulos locais das conversas classificados pelo assunto/intenção, em vez de copiar literalmente a primeira mensagem.
- Para criação de sites e documentos, a IA deve assumir padrões profissionais quando faltarem detalhes opcionais, evitando interromper o trabalho para perguntar o título da aba.

**Limites que permanecem:** pesquisa real na web e busca de imagens externas ainda não estão integradas; o modo de estudo usa as capacidades conversacionais do modelo, sem um banco de questões ou currículo próprio. Visão de imagens depende de uma chave Gemini válida. O histórico das conversas continua salvo no navegador.


## Siart AI 1.4.0 — produtividade e identidade esmeralda

- Tema escuro com acentos verde-esmeralda (`#10B981`) para foco, seleção, links, ações e estados de sucesso; o gradiente de atividade continua em preto, branco e reflexos esmeralda.
- Preferências/instruções persistentes por navegador: o usuário pode definir tom, formato e preferências gerais; o texto é enviado ao servidor no contexto da conversa e limitado a 3.000 caracteres.
- Busca local de conversas por título e conteúdo.
- Ação para copiar a resposta completa, além da cópia de blocos de código.
- O prompt do agente reforça planejamento de tarefas, transparência sobre execução, verificação de entregáveis, análise baseada nos arquivos lidos e confirmação antes de ações destrutivas/externas.

### Recursos semelhantes ao Claude que esta arquitetura ainda não oferece

Não há pesquisa web integrada ao agente, conectores externos/MCP, automação de navegador/computador, tarefas agendadas, execução de código/terminal, subagentes paralelos ou sincronização de memória entre dispositivos. As preferências da versão 1.4.0 ficam no `localStorage` do navegador. A análise de anexos continua limitada aos formatos descritos acima. Não apresentar esses recursos como disponíveis até que sejam implementados e testados.

## Siart AI 1.3.3 — revisão obrigatória antes da entrega

- Ao criar ou alterar um site, o agente precisa executar `review_website` antes de liberar a resposta final. Se tentar encerrar sem revisar, o servidor segura a resposta e exige a revisão.
- A revisão verifica HTML (título, viewport, idioma, estrutura, IDs duplicados e âncoras), recursos locais, presença de CSS, media queries responsivas e sintaxe JavaScript sem executar o código.
- Erros encontrados retornam ao agente para correção e nova revisão. O site só é marcado como concluído quando a revisão estática não aponta erros.
- A revisão é estática: não substitui a abertura da prévia nem testes visuais/interativos em um navegador real.


## Siart AI 1.5.0 — interface, movimento, voz e prompt

- **CSS reescrito do zero** (`public/styles.css`): uma única camada, sem pilhas de `!important`. Paleta de cinzas quentes no mesmo princípio do Claude; esmeralda só em ação primária, foco e sucesso. Cartões de arquivo neutros (sem gradiente).
- **Shimmer:** `.shimmer` usa um ladrilho de 200% da largura do texto, deslocado em exatos 200% por ciclo, então o fim do ciclo é idêntico ao começo (sem salto e sem o texto sumir). A fase é sincronizada pelo relógio global, e o brilho continua de onde estava quando a mensagem é reconstruída por um evento do servidor. Em "movimento reduzido" o brilho continua, mais lento.
- **Texto que sobe do chão:** cada palavra, bloco de código e mensagem do usuário é recortada pela própria base (`clip-path`) e sobe de dentro dela (`translateY(105%)` → `0`). Não usa opacidade. O texto chega em fluxo suave mesmo quando o servidor entrega a resposta de uma vez (níveis com ferramentas seguram o texto até saber se haverá chamadas).
- **Voz:** reconhecimento (`SpeechRecognition`) e síntese (`speechSynthesis`) do próprio navegador, gratuitos. A Siart escolhe a melhor voz feminina pt-BR disponível (vozes "Natural" do Edge como Francisca e Thalita, depois "Google português do Brasil", Luciana, etc.), fala em frases curtas para não ser cortada pelo Chrome, e o usuário pode escolher e testar a voz em **Preferências**. Cada resposta tem o botão **Ouvir**. Com a conversa por voz ligada, o servidor recebe `voice: true` e a Siart responde em frases curtas, sem Markdown.
- **Prompt do agente** (`src/prompt.js`): módulos de identidade, honestidade, comunicação, método de engenharia, segurança, ofício de interfaces, protocolo de ferramentas e modo voz.

**Limite honesto da voz:** a qualidade depende das vozes instaladas no aparelho. Sem uma voz neural (Edge) ou do Google (Chrome), o navegador usa uma voz mais robótica. Uma voz neural independente do aparelho exigiria um serviço de TTS no servidor.

## Siart AI 1.6.0

- **Sem logs de provedor na interface:** os avisos "X não funcionou. Usando outra IA" e a linha "via Groq" foram removidos. A troca de provedor continua automática e fica só no log do servidor. A mensagem de falha total agora é simples.
- **Mensagem de carregamento:** etapas reais (Analisando → Organizando → Elaborando → Escrevendo), tempo decorrido após 5 s, aviso em esperas longas e, ao gravar arquivos, o nome e o tamanho já gerado em tempo real.
- **Velocidade:** o texto agora sai ao vivo também nos níveis com ferramentas; limite de 2 cobranças de revisão (antes podia girar até o tempo total); limites de saída maiores (16384 / 8192 tokens) para arquivos grandes não serem cortados; o prompt longo de sites só é enviado quando o pedido envolve site ou interface.
- **Chamadas de ferramenta escritas como texto** (`<tool_call>...`) são interceptadas, convertidas em chamadas reais e nunca aparecem na tela (`src/textcalls.js`).
- **Caminhos ocultos de configuração** liberados: `.github/workflows/*.yml`, `.gitignore`, `.editorconfig`, `.nvmrc`, `.prettierrc`, `.dockerignore`, `.env.example`. `.env`, `.git` e `.history` continuam bloqueados.
- **Cartões de arquivo** transparentes, com cor e ícone próprios por tipo (HTML, CSS, JS, JSON, package, YAML, PDF, ZIP, MD, SVG, imagem...), também na lista de arquivos do projeto (`public/filekinds.js`).
- **Identidade:** Siart, criada pela Velroc, fundada por Sagaz e Knx. Não revela nem inventa detalhes do modelo interno.
- **Sites profissionais:** roteiro completo (brief, tokens, estrutura de landing, acabamento, código em arquivos pequenos) e `review_website` com avisos de qualidade (placeholders, links mortos, emoji como ícone, foco visível, movimento reduzido, CSS curto, poucas seções).
- Botão **Tentar novamente** em respostas com erro, botão de **ir ao fim** durante a rolagem e **Esc** para parar a resposta.

## Siart AI 1.7.0 — contas, planos, Elysium e Siart Code

- **Login com Google** com tela própria: fundo de retângulos coloridos em movimento (quebra-cabeça) e fade preto embaixo. Fluxo OAuth no servidor (sem script externo, o CSP continua rígido). Sessão em cookie assinado e HttpOnly; cada conta tem a própria pasta de projetos.
- **Escolha de plano** logo após o primeiro login (abre já no **Pro**), com Mensal/Anual:

| Plano | Mensal | Anual | Libera |
|---|---|---|---|
| Free | grátis | grátis | Moyenne e Basse (como era antes) |
| Pro | US$ 14,99 | US$ 52,99 | + Absoluty GTI |
| Super | US$ 51,99 | US$ 240,99 | + Elysium |
| Ultra | US$ 174,99 | US$ 730,99 | + Siart Code, 2x tokens por resposta, conversas mais longas |

- O plano é conferido **no servidor** a cada mensagem (HTTP 403 `plan_required`); a interface só mostra o cadeado.
- **Elysium** (`src/elysium.js`): doutrina de engenharia e design baseada em Apple, Stripe, Linear, Vercel, Figma, Notion, Raycast, OpenAI, Framer e Gemini, com 32 mil tokens de resposta e até 8 passos de ferramentas. É uma instrução de sistema sobre o melhor modelo configurado; a qualidade final depende dos modelos/chaves que você usa (`TIER_ELYSIUM`).
- **Siart Code** (Ultra): agente com ferramentas do GitHub (`gh_list_repos`, `gh_get_tree`, `gh_read_file`, `gh_commit_files`, `gh_open_pr`). O cliente conecta um token em Configurações; ele fica criptografado (AES-256-GCM). Só grava em branches `siart/...` e abre Pull Request; gravar na branch principal exige pedido explícito.
- **Kiwify:** crie 6 ofertas (Pro, Super e Ultra, mensal e anual), coloque os links em `KIWIFY_LINK_*`, cadastre o webhook `https://SEU-DOMINIO/api/kiwify/webhook` com o token em `KIWIFY_WEBHOOK_TOKEN` e informe os IDs dos produtos em `KIWIFY_PRODUCT_MAP`. Compra aprovada/renovada libera o plano (35 dias no mensal, 400 no anual); reembolso e chargeback voltam ao Free; cancelamento mantém até o fim do período. **Faça uma compra de teste** para conferir o formato real do webhook.
- **Configurações** (duas abas): *Geral* (conta, tema escuro/claro/sistema, prompt, voz, GitHub) e *Legal e suporte* (Termos de Serviço, Privacidade, Cookies, gerenciar cookies, comprar planos, reembolso, cancelamento, solicitar suporte e link da Fornecedora). Textos em `public/legal/` — **são modelos: revise com um advogado e inclua CNPJ/razão social**.
- **Efeito de onda** no clique (como o do ChatGPT) e fim do quadrado azul de toque; **favicon e ícones do app** (SVG, ICO, PNG, Apple, manifesto) com a lua da Siart.
- Sem Google configurado e fora de produção, o app abre como antes (modo local). Em `NODE_ENV=production` o login é obrigatório.
- Pedidos de suporte ficam em `DATA_DIR/support/`; usuários em `DATA_DIR/users/`.



## Siart AI 1.8.0 — Generative UI (Fase 1), conversas por conta e apelido

**Generative UI, Fase 1 (protocolo, validação e registro).** Quando uma interface ajuda mais que texto, a Siart responde em texto e anexa um bloco de código com a linguagem `siart-ui` contendo um JSON `{ "type", "props" }`. O fluxo é:

| Camada | Onde | O que faz |
|---|---|---|
| Component Registry | `src/ui/registry.js` | Única lista de componentes permitidos (hoje `table` e `checklist`), com esquema, normalização e limites. Também gera o trecho do prompt, então o modelo só conhece o que está registrado. |
| Schema Validator | `src/ui/schema.js` | Validador sem dependências (o projeto não usa npm): copia só campos conhecidos, limita tamanhos, remove caracteres de controle. |
| Structured Output Layer | `src/ui/protocol.js` | Fica entre o modelo e o SSE: tira os blocos do texto (mesmo cortados em qualquer ponto do stream), valida, limita a 3 por resposta e 24 mil caracteres por bloco. |
| Orquestração | `src/agent.js` (`runAgent`) | Envolve o agente atual. Eventos novos: `ui.preparing`, `ui.component`, `ui.error`. Texto, ferramentas, planos e fallback de provedores não mudaram. |
| UI Renderer + Interaction Handler | `public/genui.js` | Desenha só tipos registrados, com `textContent` (nunca HTML). Marcações do checklist são salvas na conversa. |

O modelo nunca controla permissões, execução de código nem o que é aceito. Bloco inválido, desconhecido ou grande demais é descartado, o texto da resposta fica intacto e a interface mostra um aviso com **Tentar novamente**. `GENERATIVE_UI=0` desliga tudo. O modo voz não usa componentes. Mensagens antigas continuam iguais. O histórico enviado ao modelo inclui os componentes anteriores (com as marcações atuais), para pedidos como "adicione mais itens" na próxima fase.

**Conversas por conta.** Com login, as conversas têm uma chave local por conta e uma cópia em `DATA_DIR/chats/` (`GET/PUT /api/chats`, reconstruída por lista de permissões a cada gravação). Trocar de conta no mesmo navegador não mistura conversas; as de antes das contas vão para a primeira conta que entrar. Exclusões usam lápides para não ressuscitar em outro aparelho. Conflito entre aparelhos: vale a conversa alterada por último.

**Continuar conectado.** A sessão já durava 30 dias; agora ela renova sozinha enquanto a pessoa usa o site, e uma sessão válida cujo cadastro sumiu do disco recria a conta gratuita em vez de deslogar. Se mesmo assim pedir login a cada visita, confira `SESSION_SECRET` fixo e disco persistente.

**Apelido.** "Quer que eu te chame como?" na tela inicial (com o texto de apoio embaixo) e em Configurações. Depois de salvo: "Seja bem-vindo(a) Nome!". O nome também vai ao prompt (`POST /api/profile`).

**Ainda não existe (fases 2 a 5):** formulários, provas, gráficos, calculadoras, linhas do tempo, cenários HTML em iframe isolado, exportação e pedidos de alteração de componentes.
