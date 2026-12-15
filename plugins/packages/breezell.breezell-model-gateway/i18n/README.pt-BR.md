# Breezell Model Gateway

Coloca o pool de contas do Breezell na sua área de trabalho como um aplicativo próprio. Enquanto o Breezell está fechado, o Claude Code, o Codex e os seus outros agentes continuam alcançando o gateway, com a mesma configuração e as mesmas chaves.

Você não precisa deste plugin para usar o pool de contas: Box ▸ Pool de contas no Breezell funciona por completo sozinho, com Conectar agentes, Compartilhar API e o próprio gateway. Instale o plugin quando quiser que o gateway continue atendendo depois que você sair do Breezell.

## O que ele faz

- **Um aplicativo na sua área de trabalho.** Ao instalar o plugin, **Pool de contas do Breezell** é adicionado ao seu computador: na área de trabalho e no menu Iniciar no Windows; na pasta Aplicativos da sua pasta pessoal, com um alias na área de trabalho, no macOS; e no menu de aplicativos e na área de trabalho no Linux. Ele abre em uma janela própria.
- **Continua atendendo com o Breezell fechado.** Se o aplicativo estiver em execução (aberto pelo atalho ou iniciado quando você entra no computador), ao sair do Breezell o gateway continua atendendo o Claude Code, o Codex, o OpenCode, o Gemini CLI e outros apps. Fechar a janela do aplicativo não o interrompe; **Sair** sim.
- **Um gateway de cada vez.** Só um dos dois executa o gateway. Quem o executa continua com ele; quando fecha, o outro assume no mesmo endereço, se estiver em execução, e os seus agentes continuam funcionando durante a troca. O aplicativo mostra qual dos dois o executa e desde quando, e **Parar** em qualquer um deles o interrompe.
- **A mesma configuração e as mesmas chaves do Breezell.** Ele usa o que você salvou em Box ▸ Pool de contas ▸ Conectar agentes: o mesmo endereço do gateway, o mesmo token e as mesmas chaves. Nada precisa ser configurado duas vezes. Se ainda não houver nada salvo, o aplicativo pede que você salve a configuração no Breezell primeiro.
- **Inicia quando você entra, se quiser.** Com **Iniciar o gateway quando eu entrar neste computador** ativado, o aplicativo inicia em segundo plano quando você entra no computador.

## A janela do aplicativo

- Se o gateway está em execução, neste aplicativo ou no Breezell, com **Iniciar** e **Parar**.
- O endereço e o token do gateway, com **Copiar token**, e se o gateway está compartilhado na sua rede local.
- Os seus agentes: **Aplicar ao** Claude Code, Codex, OpenCode ou Gemini CLI liga esse agente ao gateway com o modelo que você escolher, e **Restaurar original** devolve as configurações dele.
- Chaves: **Criar chave** (uma chave nova é mostrada só uma vez, então copie na hora), e pausar, retomar ou revogar uma chave. Uma chave criada aqui pode usar todos os modelos de API e nenhum dos seus logins; modelos, limites, data de término e logins são escolhidos no Breezell, em Box ▸ Pool de contas ▸ Compartilhar API.
- Uso: solicitações e tokens, por agente.

A janela abre como uma janela de aplicativo do Microsoft Edge ou do Google Chrome, sem abas nem barra de endereço (todo Windows 10 e 11 tem o Edge); sem nenhum dos dois, ela abre no seu navegador padrão. O aplicativo roda com o Breezell instalado no seu computador, então não precisa de mais nada, mas mantenha o Breezell instalado.

## Como abrir

- O atalho na área de trabalho ou no menu Iniciar (Aplicativos no macOS, o menu de aplicativos no Linux).
- No Breezell: Box ▸ Pool de contas ▸ Conectar agentes ▸ Aplicativo de desktop ▸ **Abrir**.
- Pela paleta de comandos: **Breezell Account Pool: Open the Account Pool Desktop App**.

Os atalhos são criados uma única vez, na primeira vez que o plugin inicia. Um atalho que você apagar continua apagado; **Breezell Account Pool: Add Desktop and Start Menu Shortcuts** cria os atalhos de novo.

## Remover

Ao desinstalar o plugin, o aplicativo é fechado e são removidos o próprio aplicativo, os atalhos e o início ao entrar. O pool de contas do Breezell, a sua configuração e as suas chaves ficam, e Box ▸ Pool de contas funciona como antes.

## Observações

- Ele não pede nenhuma permissão.
- Funciona no Windows, no macOS e no Linux.
- Precisa do Breezell 1.4.755 ou posterior. Em um mais antigo, o Breezell não o instala.
