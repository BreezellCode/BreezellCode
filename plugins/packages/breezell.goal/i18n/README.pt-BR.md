# Persistent

Persistent para qualquer modelo: a IA continua trabalhando no seu pedido até que esteja concluído e verificado.

Normalmente a IA para quando acha que respondeu. Com o Persistent ativado, cada vez que ela para, o Breezell pergunta o que ela faria em seguida se você simplesmente dissesse "continue", e continua a conversa por ela. Antes de a execução terminar, o trabalho é verificado em relação ao que você pediu. Ela termina quando o trabalho está concluído, quando só você pode fazê-lo avançar ou ao chegar a um limite que você definiu.

```
/persistent make all tests in the parser package pass and lint clean
```

Ele traz para o Breezell o modo Persistent do Codex CLI, para qualquer modelo e qualquer provedor, inclusive agentes de plugins como o Claude Code.

## Como usar

- `/persistent <tarefa>`: ativa nesta conversa e começa a tarefa.
- Só `/persistent`: ativa, e sua próxima mensagem é a tarefa. Cada mensagem que você enviar depois inicia uma execução própria, até você digitar `/persistent` de novo para desativar.
- `/goal <objetivo>` continua funcionando: envia o objetivo como "Objetivo: …".
- O botão **Persistent** ao lado da caixa de chat abre o mesmo, além dos limites desta conversa e do modelo que verifica o trabalho.

Uma linha acima da caixa de chat mostra como está (trabalhando, verificando o trabalho, aguardando um comando ou um subagente, em espera, aguardando você aprovar o plano, concluído, precisa de você), com botões para Pausar, Continuar, Acordar agora ou Desativar. Ela também aparece no celular e na versão web.

| Comando | O que faz |
| --- | --- |
| `/persistent <tarefa>` | Ativa e começa a tarefa. |
| `/persistent` | Ativa ou desativa nesta conversa. |
| `/persistent status` | Diz como está. |
| `/persistent pause` | Para depois do turno atual, até você clicar em Continuar. |
| `/persistent resume` | Continua. Depois de um limite, começa uma nova execução com o mesmo tanto. |
| `/persistent off` | Desativa. A IA é avisada de que as instruções não valem mais. |
| `/persistent limits` | Os limites desta conversa. |

## Como funciona

- **Instruções que a IA lê e você não vê.** Junto com a sua mensagem, a IA recebe as instruções do modo Persistent do Codex: antecipar os próximos pedidos, verificar o próprio trabalho, somar novos pedidos ao trabalho, não criar automações para se manter rodando e não ir além da autoridade que você deu. Elas só são enviadas de novo quando mudam ou a cada 10 rodadas, então uma execução longa continua barata.
- **Cada continuação** informa à IA a hora, o prazo e quanto do orçamento da execução já foi usado, e pede que ela trabalhe com base em evidências, confira se está avançando e revise cada um dos seus pedidos antes de dizer que terminou. Perto do fim do orçamento, ela é orientada a encerrar.
- **Relatórios.** A IA pode dizer que terminou, que está bloqueada ou que tem novidades (`persistent_report`), e perguntar como está a execução (`persistent_status`).
- **A verificação.** Quando a IA diz que terminou (ou um turno não fez nada, ou dois turnos seguidos terminaram sem ela informar como está), um modelo confere o registro do trabalho, os comandos e seus resultados, em relação aos seus pedidos. Se não foi atendido, a próxima mensagem diz o que falta. Você também pode verificar depois de cada turno, ou nunca.
- **Bloqueada** só conta na segunda vez: na primeira, a IA é questionada se realmente não há mais nada que possa fazer.
- **Em espera.** Para esperar algo fora da conversa (um deploy, uma CI), a IA pode aguardar em repouso (`persistent_sleep`) em vez de ficar consultando: nenhum token é gasto, e ela acorda com a sua mensagem ou com **Acordar agora**.
- **Trabalho em segundo plano.** Enquanto um comando que ela iniciou ou um subagente ainda está trabalhando, ela espera terminar e não verifica nem envia nada.

## Limites e configurações

Em **Opções de Recursos › Persistent**:

| Configuração | Padrão |
| --- | --- |
| Mensagens que pode enviar por conta própria em cada execução | 20 |
| Limite de tokens por execução (`500k`, `2m`, `off`) | off |
| Limite de tempo por execução, em minutos | sem limite |
| Quando o trabalho é verificado | quando a IA diz que terminou |
| Modelo que verifica o trabalho | o modelo do chat |
| Parar após estes turnos seguidos sem ferramentas | 3 |
| A IA pode aguardar em repouso algo externo / espera mais longa | ativado / 60 minutos |
| Segundos de espera entre rodadas | 0 |
| Avisar quando terminar ou precisar de mim | ativado |
| Depois de clicar em Parar | continuar quando eu escrever |
| Depois que o Breezell reiniciar | esperar por mim |

Por conversa, no início ou no fim de uma mensagem: `/persistent --rounds 10 --tokens 200k --minutes 30 --check every <tarefa>`, ou só os parâmetros, para defini-los sem começar.

Tokens são **tokens novos** desde o início da execução, conforme seu provedor informa: entrada não lida do cache, mais a saída, mais o que a verificação usou. Os tokens dos subagentes estão incluídos.

## O que o faz parar

O trabalho está concluído; só você pode fazê-lo avançar; a verificação diz que não dá para fazer; três turnos seguidos sem usar nenhuma ferramenta; três turnos seguidos em que todas as ferramentas falharam; três verificações sem veredito; um limite; ou você: Parar, Pausar ou desativar. O som e o aviso de conclusão vêm uma única vez, quando a execução terminou de verdade.

## O que ele não faz

- Nunca aprova uma chamada de ferramenta. Um comando que precisa da sua aprovação espera você.
- Não começa sozinho depois de reiniciar, a menos que você configure assim.
- Não roda na conversa de um subagente: a execução da conversa principal já cobre os subagentes dela.
- As mensagens dele não se passam por suas: levam o nome dele, a IA é avisada de que você não as digitou, e elas não vão para suas memórias.

## Modelos

O Persistent é o loop do próprio plugin, então funciona com todos os modelos e provedores do Breezell e com agentes de plugins como o Claude Code (as ferramentas chegam até eles pelo servidor MCP do Breezell). O Breezell não tem uma intensidade de raciocínio "persistent" própria; o loop faz aquilo para que serve a intensidade persistent do Codex.

## Permissões

| Permissão | Para quê |
| --- | --- |
| `chat.events`, `chat.read` | Saber quando um turno termina e ler a conversa com o Persistent ativado para verificar o trabalho. |
| `chat.send` | Continuar a conversa e segurar o som de conclusão até o fim. |
| `models.request` | Verificar o trabalho. É cobrado como qualquer pedido seu. |
| `ui.contribute` | O botão, a linha de status e as configurações. |
| `agent.tools` | Para a IA poder informar e aguardar em repouso. Sem ela, decide a verificação. |
| `chat.intercept` (opcional) | Receber `/persistent` da caixa de chat e passar à IA as instruções junto com as suas mensagens. Sem ela, use o botão. |
| `models.select` (opcional) | Só para listar os modelos quando você escolhe o que verifica. |

Só lê as conversas com o Persistent ativado, e o que lê vai apenas para os seus próprios modelos.

## Requisitos

Um Breezell mais novo que 1.4.41. A linha de status e as instruções que acompanham as mensagens que ele envia precisam do Breezell 1.4.755; em um mais antigo, uma faixa mostra como está e as instruções vão na própria mensagem.

## Compilação

```
npm install
npm test            # logic, words and the strip's page
npm run package:open
```

## Licença

MIT
