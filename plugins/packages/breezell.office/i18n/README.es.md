# Breezell Office

Hojas de cálculo, documentos de Word, presentaciones, PDF e imágenes: ábrelos en Breezell o directamente desde tu equipo, trabaja en ellos a mano y pregunta por ellos en el chat. El plugin nunca se conecta a internet por su cuenta y no hay que instalar nada más.

## Qué abre

| Tipo | Archivos | A mano |
| --- | --- | --- |
| Hojas de cálculo | xlsx, xlsm, xltx, xltm, csv, tsv; también xls, xlsb, ods, et | fórmulas con recálculo, copiar y pegar con Excel, rellenar, ordenar, filtrar, formatos, gráficos, tablas, formato condicional, validación de datos, notas, vínculos, nombres, grupos, tablas de resumen, configuración de página |
| Documentos | docx, docm, dotx, dotm; también doc, rtf, odt, wps | páginas como en papel, títulos, listas, tablas, imágenes, vínculos, encabezados y pies de página, configuración de página, notas al pie, tabla de contenido, comentarios, control de cambios |
| Presentaciones | pptx, pptm, ppsx, potx; también ppt, pps, dps | texto, formas, líneas, imágenes, tablas, gráficos, diseños, tema, fondos, transiciones, animaciones, secciones, notas, presentación con vista del moderador |
| PDF | pdf | lectura, búsqueda, resaltado, notas, sellos, dibujo, firmas, formularios, cambio del texto y las imágenes impresos, censura, páginas, encabezados, marcas de agua, contraseñas |
| Imágenes | png, jpg, gif, webp, bmp, avif, ico, tif, svg | zoom, anterior y siguiente, girar, reflejar, recortar, enderezar, cambiar el tamaño, luz y color, dibujo, texto, mosaico |

Todo se puede imprimir y guardar como PDF, y los archivos de Office pueden llevar contraseña. Los archivos de un formato antiguo o distinto se guardan como un xlsx, docx, pptx o png nuevo; el archivo antiguo queda como está.

**Libro nuevo**, **Documento de Word nuevo** y **Nueva presentación** están en la paleta de comandos.

## Abrir archivos desde tu equipo

Abre aquí un archivo así, elige **Abrir estos archivos desde el sistema…** en su menú ☰ y marca los tipos de archivo. A partir de ahí, un doble clic abre el archivo en una ventana pequeña propia, sin el editor. Puedes deshacerlo en el mismo sitio cuando quieras. Para algunos tipos, como las fotos, Windows pregunta una vez más: elige Breezell Office y pulsa **Siempre**.

En el editor, el botón del extremo derecho de la barra también abre el archivo en una ventana así.

## Con el chat

- **Preguntar en el chat** (Ctrl+L) pone el archivo, o lo que seleccionaste en él, en el cuadro de mensaje como una referencia de archivo propia de Breezell, con el lugar tras el nombre: `sales.xlsx:Plan!A1:C10`.
- El Agent puede leer estos archivos, crear otros nuevos y cambiarlos. En un archivo abierto sus cambios se ven al momento, quedan marcados y se deshacen en un solo paso.
- Si el archivo cambia en el disco, se muestra de nuevo al momento. Si tienes cambios sin guardar, se te pregunta cuál conservar.

## Qué conserva

Al guardar solo cambia lo que se editó. Las macros y todo lo que el plugin no muestra quedan en el archivo tal como están. Si algo no se pudiera conservar, el archivo no se guarda y se te dice por qué. Las macros no se ejecutan nunca. Si una ventana termina de forma inesperada, el trabajo sin guardar se conserva y se ofrece la próxima vez.

## Qué no puede hacer

- **Hojas de cálculo:** las tablas dinámicas se conservan pero no se actualizan; en su lugar puedes crear una tabla de resumen. Los tipos de gráfico más nuevos se ven como un cuadro con su título. No se puede responder a los comentarios.
- **Documentos:** no se pueden leer los de Word 95 y anteriores.
- **Presentaciones:** los diagramas (SmartArt) se ven pero no se editan. Las animaciones de los ppt antiguos se pierden al guardar como pptx.
- **PDF:** el texto cambiado no pasa a la línea siguiente, y las palabras de un documento escaneado no se pueden cambiar ni buscar.
- **Imágenes:** no admite HEIC ni archivos RAW de cámara. Una animación editada conserva solo su primera imagen.

## Permisos

Añadir referencias de archivos al cuadro de mensaje (activo desde el principio) y ofrecer herramientas al Agent (se pide cuando hace falta por primera vez). El plugin funciona también sin ellos.
