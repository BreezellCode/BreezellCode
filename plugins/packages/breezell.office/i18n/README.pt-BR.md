# Breezell Office

Planilhas, documentos do Word, apresentações, PDF e imagens: abra no Breezell ou direto do seu computador, trabalhe neles à mão e pergunte sobre eles no chat. O plugin nunca se conecta à internet por conta própria e não é preciso instalar mais nada.

## O que abre

| Tipo | Arquivos | À mão |
| --- | --- | --- |
| Planilhas | xlsx, xlsm, xltx, xltm, csv, tsv; também xls, xlsb, ods, et | fórmulas com recálculo, copiar e colar com o Excel, preencher, classificar, filtrar, formatos, gráficos, tabelas, formatação condicional, validação de dados, anotações, links, nomes, grupos, tabelas de resumo, configuração da página |
| Documentos | docx, docm, dotx, dotm; também doc, rtf, odt, wps | páginas como no papel, títulos, listas, tabelas, imagens, links, cabeçalhos e rodapés, configuração da página, notas de rodapé, sumário, comentários, alterações controladas |
| Apresentações | pptx, pptm, ppsx, potx; também ppt, pps, dps | texto, formas, linhas, imagens, tabelas, gráficos, layouts, tema, planos de fundo, transições, animações, seções, anotações, apresentação de slides com modo do apresentador |
| PDF | pdf | leitura, busca, destaque, notas, carimbos, desenho, assinaturas, formulários, alteração do texto e das imagens impressos, tarjas, páginas, cabeçalhos, marcas-d'água, senhas |
| Imagens | png, jpg, gif, webp, bmp, avif, ico, tif, svg | zoom, anterior e próxima, girar, espelhar, cortar, endireitar, redimensionar, luz e cor, desenho, texto, mosaico |

Tudo pode ser impresso e salvo como PDF, e os arquivos do Office podem ter senha. Arquivos de um formato antigo ou diferente são salvos como um novo xlsx, docx, pptx ou png; o arquivo antigo fica como está.

**Nova pasta de trabalho**, **Novo documento do Word** e **Nova apresentação** estão na paleta de comandos.

## Abrir arquivos direto do computador

Abra aqui um arquivo assim, escolha **Abrir estes arquivos pelo sistema…** no menu ☰ dele e marque os tipos de arquivo. Depois disso, um clique duplo abre o arquivo em uma janela pequena própria, sem o editor. Você pode desfazer isso no mesmo lugar quando quiser. Para alguns tipos, como fotos, o Windows pergunta mais uma vez: escolha Breezell Office e clique em **Sempre**.

No editor, o botão na ponta direita da barra também abre o arquivo em uma janela assim.

## Com o chat

- **Perguntar no chat** (Ctrl+L) coloca o arquivo, ou o que você selecionou nele, na caixa de mensagem como uma referência de arquivo do próprio Breezell, com o lugar depois do nome: `sales.xlsx:Plan!A1:C10`.
- O Agent pode ler esses arquivos, criar novos e alterá-los. Em um arquivo aberto as alterações aparecem na hora, ficam marcadas e podem ser desfeitas em um só passo.
- Se o arquivo muda no disco, ele é mostrado de novo na hora. Se você tem alterações não salvas, o plugin pergunta qual manter.

## O que mantém

Ao salvar, só muda o que foi editado. As macros e tudo o que o plugin não mostra ficam no arquivo como estão. Se algo não puder ser mantido, o arquivo não é salvo e você fica sabendo o motivo. As macros nunca são executadas. Se uma janela termina de repente, o trabalho não salvo é guardado e oferecido da próxima vez.

## O que não faz

- **Planilhas:** as tabelas dinâmicas são mantidas, mas não atualizadas; no lugar delas você pode criar uma tabela de resumo. Os tipos de gráfico mais novos aparecem como uma caixa com o título. Não é possível responder a comentários.
- **Documentos:** arquivos do Word 95 e anteriores não podem ser lidos.
- **Apresentações:** diagramas (SmartArt) podem ser vistos, mas não editados. As animações de ppt antigos se perdem ao salvar como pptx.
- **PDF:** o texto alterado não passa para a linha seguinte, e as palavras de um documento digitalizado não podem ser alteradas nem buscadas.
- **Imagens:** não abre HEIC nem arquivos RAW de câmera. Uma animação editada fica só com a primeira imagem.

## Permissões

Adicionar referências de arquivos à caixa de mensagem (ativo desde o início) e oferecer ferramentas ao Agent (pedida quando for necessária pela primeira vez). O plugin também funciona sem elas.
