# Persistent

Persistent para cualquier modelo: la IA sigue trabajando en tu petición hasta que esté hecha y verificada.

Normalmente la IA se detiene cuando cree que ya respondió. Con Persistent activado, cada vez que se detiene, Breezell le pregunta qué haría a continuación si simplemente le dijeras "sigue", y continúa la conversación por ella. Antes de que termine la ejecución, su trabajo se comprueba frente a lo que pediste. Termina cuando el trabajo está hecho, cuando solo tú puedes hacerlo avanzar o al llegar a un límite que hayas fijado.

```
/persistent make all tests in the parser package pass and lint clean
```

Trae a Breezell el modo Persistent de Codex CLI, para cualquier modelo y cualquier proveedor, incluidos agentes de plugins como Claude Code.

## Cómo usarlo

- `/persistent <tarea>`: lo activa en esta conversación y empieza con la tarea.
- `/persistent` solo: lo activa, y tu próximo mensaje es la tarea. Cada mensaje que envíes después inicia su propia ejecución, hasta que vuelvas a escribir `/persistent` para desactivarlo.
- `/goal <objetivo>` sigue funcionando: envía el objetivo como "Objetivo: …".
- El botón **Persistent** junto al cuadro de chat abre lo mismo, además de los límites de esta conversación y el modelo que comprueba el trabajo.

Una línea sobre el cuadro de chat muestra cómo va (trabajando, comprobando el trabajo, esperando un comando o un subagente, en espera, esperando a que apruebes el plan, terminado, te necesita), con botones para Pausar, Seguir, Despertar ya o Desactivar. También se ve en el teléfono y en la versión web.

| Comando | Qué hace |
| --- | --- |
| `/persistent <tarea>` | Lo activa y empieza con la tarea. |
| `/persistent` | Lo activa o lo desactiva en esta conversación. |
| `/persistent status` | Dice cómo va. |
| `/persistent pause` | Se detiene tras el turno actual, hasta que pulses Seguir. |
| `/persistent resume` | Sigue. Tras un límite, empieza una nueva ejecución con otro tanto. |
| `/persistent off` | Lo desactiva. A la IA se le dice que las instrucciones ya no rigen. |
| `/persistent limits` | Los límites de esta conversación. |

## Cómo funciona

- **Instrucciones que lee la IA y tú no ves.** Junto con tu mensaje, la IA recibe las instrucciones del modo Persistent de Codex: anticipar lo que pedirás después, verificar su trabajo, sumar las nuevas peticiones al trabajo, no crear automatizaciones para mantenerse en marcha y no ir más allá de la autoridad que le diste. Solo se vuelven a enviar cuando cambian o cada 10 rondas, así que una ejecución larga sigue saliendo barata.
- **Cada continuación** le dice a la IA la hora, el plazo y cuánto lleva usado del presupuesto de la ejecución, y le pide que trabaje a partir de pruebas, que compruebe que avanza y que revise cada una de tus peticiones antes de decir que terminó. Cerca del final del presupuesto se le pide que vaya cerrando.
- **Informes.** La IA puede decir que terminó, que está bloqueada o que tiene novedades (`persistent_report`), y preguntar cómo va la ejecución (`persistent_status`).
- **La comprobación.** Cuando la IA dice que terminó (o un turno no hizo nada, o dos turnos seguidos acabaron sin que informara de cómo va), un modelo revisa el registro del trabajo, los comandos y sus resultados, frente a tus peticiones. Si no se cumple, el siguiente mensaje dice lo que falta. También puedes hacer que se compruebe tras cada turno, o nunca.
- **Bloqueada** solo cuenta a la segunda: la primera vez se le pregunta a la IA si de verdad no queda nada más que pueda hacer.
- **En reposo.** Para esperar algo fuera de la conversación (un despliegue, una CI), la IA puede esperar en reposo (`persistent_sleep`) en lugar de consultar una y otra vez: no gasta tokens, y la despierta tu mensaje o **Despertar ya**.
- **Trabajo en segundo plano.** Mientras un comando que inició o un subagente siga trabajando, espera a que termine y no comprueba ni envía nada.

## Límites y ajustes

En **Opciones de funciones › Persistent**:

| Ajuste | Por defecto |
| --- | --- |
| Mensajes que puede enviar por su cuenta en cada ejecución | 20 |
| Límite de tokens por ejecución (`500k`, `2m`, `off`) | off |
| Límite de tiempo por ejecución, en minutos | sin límite |
| Cuándo se comprueba el trabajo | cuando la IA dice que terminó |
| Modelo que comprueba el trabajo | el modelo del chat |
| Parar tras estos turnos seguidos sin herramientas | 3 |
| La IA puede esperar en reposo a algo externo / espera más larga | activado / 60 minutos |
| Segundos de espera entre rondas | 0 |
| Avisarme cuando termine o me necesite | activado |
| Después de pulsar Detener | seguir cuando escriba |
| Después de reiniciar Breezell | esperarme |

Por conversación, al principio o al final de un mensaje: `/persistent --rounds 10 --tokens 200k --minutes 30 --check every <tarea>`, o solo los parámetros, para fijarlos sin empezar.

Los tokens son **tokens nuevos** desde que empezó la ejecución, según los informa tu proveedor: la entrada no leída de caché, más la salida, más lo que usó la comprobación. Los tokens de los subagentes están incluidos.

## Qué lo detiene

El trabajo está hecho; solo tú puedes hacerlo avanzar; la comprobación dice que no se puede hacer; tres turnos seguidos sin usar ninguna herramienta; tres turnos seguidos en los que fallaron todas las herramientas; tres comprobaciones sin veredicto; un límite; o tú: Detener, Pausar o desactivarlo. El sonido y el aviso de finalización llegan una sola vez, cuando la ejecución ha terminado de verdad.

## Lo que no hace

- Nunca aprueba una llamada a herramienta. Un comando que necesita tu aprobación te espera.
- No empieza por sí solo tras un reinicio, salvo que lo configures así.
- No funciona en la conversación de un subagente: la ejecución de la conversación principal ya cubre a sus subagentes.
- Sus mensajes no se hacen pasar por tuyos: llevan su nombre, a la IA se le dice que no los escribiste y no acaban en tus recuerdos.

## Modelos

Persistent es el bucle propio del plugin, así que funciona con todos los modelos y proveedores de Breezell, y con agentes de plugins como Claude Code (las herramientas les llegan a través del servidor MCP de Breezell). Breezell no tiene una intensidad de razonamiento "persistent" propia; el bucle hace aquello para lo que sirve la intensidad persistent de Codex.

## Permisos

| Permiso | Para qué |
| --- | --- |
| `chat.events`, `chat.read` | Saber cuándo termina un turno y leer la conversación con Persistent activado para poder comprobar el trabajo. |
| `chat.send` | Continuar la conversación y retener el sonido de finalización hasta el final. |
| `models.request` | Comprobar el trabajo. Se factura como cualquier solicitud tuya. |
| `ui.contribute` | El botón, la línea de estado y los ajustes. |
| `agent.tools` | Para que la IA pueda informar y esperar en reposo. Sin él, decide la comprobación. |
| `chat.intercept` (opcional) | Recibir `/persistent` desde el cuadro de chat y dar a la IA sus instrucciones junto con tus mensajes. Sin él, usa el botón. |
| `models.select` (opcional) | Solo para listar los modelos cuando eliges el que comprueba. |

Solo lee las conversaciones con Persistent activado, y lo que lee solo va a tus propios modelos.

## Requisitos

Un Breezell posterior a 1.4.41. La línea de estado y las instrucciones que acompañan a los mensajes que envía necesitan Breezell 1.4.755; en uno anterior, una franja muestra cómo va y las instrucciones van dentro del propio mensaje.

## Compilación

```
npm install
npm test            # logic, words and the strip's page
npm run package:open
```

## Licencia

MIT
