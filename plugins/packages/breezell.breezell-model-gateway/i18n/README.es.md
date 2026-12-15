# Breezell Model Gateway

Pone el pool de cuentas de Breezell en tu escritorio como una aplicación propia. Mientras Breezell está cerrado, Claude Code, Codex y tus otros agentes siguen llegando a la puerta de enlace, con la misma configuración y las mismas claves.

No necesitas este complemento para usar el pool de cuentas: Box ▸ Pool de cuentas en Breezell funciona por completo por sí solo, con Conectar agentes, Compartir API y la propia puerta de enlace. Instálalo cuando quieras que la puerta de enlace siga funcionando después de salir de Breezell.

## Qué hace

- **Una aplicación en tu escritorio.** Al instalarlo se añade **Pool de cuentas de Breezell** a tu equipo: en el escritorio y en el menú Inicio en Windows; en la carpeta Aplicaciones de tu carpeta de inicio, con un alias en el escritorio, en macOS; y en el menú de aplicaciones y en el escritorio en Linux. Se abre en una ventana propia.
- **Sigue funcionando con Breezell cerrado.** Si la aplicación está en marcha (abierta desde su acceso directo o iniciada al entrar en el equipo), al salir de Breezell la puerta de enlace sigue atendiendo a Claude Code, Codex, OpenCode, Gemini CLI y otras apps. Cerrar la ventana de la aplicación no la detiene; **Salir** sí.
- **Una sola puerta de enlace a la vez.** Solo uno de los dos ejecuta la puerta de enlace. El que la ejecuta la conserva; cuando se cierra, el otro toma el relevo en la misma dirección si está en marcha, así que tus agentes siguen funcionando durante el cambio. La aplicación muestra cuál la ejecuta y desde cuándo, y **Detener** en cualquiera de los dos la detiene.
- **La misma configuración y claves que Breezell.** Usa lo que guardaste en Box ▸ Pool de cuentas ▸ Conectar agentes: la misma dirección de la puerta de enlace, el mismo token y las mismas claves. No hay que configurar nada dos veces. Si todavía no hay nada guardado, la aplicación te pide que guardes primero la configuración en Breezell.
- **Se inicia al entrar, si quieres.** Con **Iniciar la puerta de enlace al entrar en este equipo** activado, la aplicación se inicia en segundo plano cuando entras en tu equipo.

## La ventana de la aplicación

- Si la puerta de enlace está en marcha, en esta aplicación o en Breezell, con **Iniciar** y **Detener**.
- La dirección y el token de la puerta de enlace, con **Copiar token**, y si la puerta de enlace se comparte en tu red local.
- Tus agentes: **Aplicar a** Claude Code, Codex, OpenCode o Gemini CLI conecta ese agente a la puerta de enlace con el modelo que elijas, y **Restaurar original** devuelve su propia configuración.
- Claves: **Crear clave** (una clave nueva solo se muestra una vez, así que cópiala en ese momento), y pausar, reanudar o revocar una clave. Una clave creada aquí puede usar todos los modelos de API y ninguno de tus inicios de sesión; los modelos, límites, fecha de fin e inicios de sesión se eligen en Breezell, en Box ▸ Pool de cuentas ▸ Compartir API.
- Uso: solicitudes y tokens, por agente.

La ventana se abre como una ventana de aplicación de Microsoft Edge o Google Chrome, sin pestañas ni barra de direcciones (todo Windows 10 y 11 tiene Edge); si no hay ninguno de los dos, se abre en tu navegador predeterminado. La aplicación funciona con el Breezell instalado en tu equipo, así que no necesita nada más, pero no desinstales Breezell.

## Cómo abrirla

- Su acceso directo en el escritorio o en el menú Inicio (Aplicaciones en macOS, el menú de aplicaciones en Linux).
- En Breezell: Box ▸ Pool de cuentas ▸ Conectar agentes ▸ Aplicación de escritorio ▸ **Abrir**.
- Desde la paleta de comandos: **Breezell Account Pool: Open the Account Pool Desktop App**.

Los accesos directos se crean una sola vez, la primera vez que se inicia el complemento. Uno que borres sigue borrado; **Breezell Account Pool: Add Desktop and Start Menu Shortcuts** los vuelve a crear.

## Quitarlo

Al desinstalar el complemento, la aplicación se cierra y se eliminan la propia aplicación, sus accesos directos y su inicio al entrar. El pool de cuentas de Breezell, tu configuración y tus claves se quedan, y Box ▸ Pool de cuentas funciona como antes.

## Notas

- No pide ningún permiso.
- Funciona en Windows, macOS y Linux.
- Necesita Breezell 1.4.755 o posterior. En uno más antiguo, Breezell no lo instala.
