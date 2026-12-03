function verificarNovosArquivos() {
  const FOLDER_ID = 'SEU_FOLDER_ID_AQUI';
  const EMAILS_DESTINO = [
    'destinatario1@exemplo.com',
    'destinatario2@exemplo.com'
  ];
  const INTERVALO_HORAS = 12;
  const MAX_ENVIOS_DIA = 2;
  const MAX_RESUMOS_HTML = 200;
  const MAX_TEMPO_MS = 210000; // ~3,5 min de segurança (limite é 6 min)

  const inicioExecucao = Date.now();
  const agora = new Date();
  const horaAtual = agora.getHours();

  // Janela permitida: das 8h até antes das 16h (8h às 15h59)
  if (horaAtual < 8 || horaAtual >= 16) {
    console.log('Fora da janela de 8h às 16h. Hora atual:', horaAtual);
    return;
  }

  const props = PropertiesService.getScriptProperties();
  const ultimaVerificacaoStr = props.getProperty('ULTIMA_VERIFICACAO');

  // Na primeira execução, considera as últimas 12 horas
  const ultimaVerificacao = ultimaVerificacaoStr
    ? new Date(ultimaVerificacaoStr)
    : new Date(agora.getTime() - INTERVALO_HORAS * 60 * 60 * 1000);

  const pastaRaiz = DriveApp.getFolderById(FOLDER_ID);
  const nomePastaRaiz = pastaRaiz.getName();
  const urlRaiz = pastaRaiz.getUrl();

  const filaSalvaStr = props.getProperty('FILA_PASTAS_PENDENTES');
  const resumosSalvosStr = props.getProperty('RESUMOS_AGRUPADOS');
  const totalSalvoStr = props.getProperty('TOTAL_ARQUIVOS_ACUMULADO');

  const filaPastas = filaSalvaStr
    ? JSON.parse(filaSalvaStr)
    : [{ id: FOLDER_ID, caminho: nomePastaRaiz, url: urlRaiz }];

  // Chave: `${responsavel}||${caminhoPasta}`
  const mapaGrupos = resumosSalvosStr ? JSON.parse(resumosSalvosStr) : {};
  let totalArquivos = totalSalvoStr ? Number(totalSalvoStr) : 0;

  const cacheUsuarios = {};
  let atingiuTempoLimite = false;

  while (filaPastas.length > 0) {
    if (Date.now() - inicioExecucao > MAX_TEMPO_MS) {
      atingiuTempoLimite = true;
      break;
    }

    const atualInfo = filaPastas.shift();
    let pastaAtual;
    try {
      pastaAtual = DriveApp.getFolderById(atualInfo.id);
    } catch (e) {
      console.log('Pasta ignorada/inacessível:', atualInfo.id);
      continue;
    }

    const caminhoAtual = atualInfo.caminho;
    const urlPastaAtual = atualInfo.url || pastaAtual.getUrl();
    const arquivos = pastaAtual.getFiles();

    while (arquivos.hasNext()) {
      if (Date.now() - inicioExecucao > MAX_TEMPO_MS) {
        atingiuTempoLimite = true;
        filaPastas.unshift({
          id: atualInfo.id,
          caminho: caminhoAtual,
          url: urlPastaAtual
        });
        break;
      }

      const arquivo = arquivos.next();
      const dataCriacao = arquivo.getDateCreated();

      if (dataCriacao > ultimaVerificacao) {
        totalArquivos++;
        const responsavel = obterResponsavelArquivo(arquivo, cacheUsuarios);
        const horarioMs = dataCriacao.getTime();
        const horarioFormatado = formatarHorario(dataCriacao);
        const chave = `${responsavel}||${caminhoAtual}`;

        if (!mapaGrupos[chave]) {
          mapaGrupos[chave] = {
            responsavel: responsavel,
            pasta: caminhoAtual,
            urlPasta: urlPastaAtual,
            quantidade: 1,
            ultimoHorarioMs: horarioMs,
            horarioFormatado: horarioFormatado,
            exemplos: [{ nome: arquivo.getName(), url: arquivo.getUrl() }]
          };
        } else {
          mapaGrupos[chave].quantidade += 1;
          if (!mapaGrupos[chave].urlPasta && urlPastaAtual) {
            mapaGrupos[chave].urlPasta = urlPastaAtual;
          }
          if (horarioMs >= mapaGrupos[chave].ultimoHorarioMs) {
            mapaGrupos[chave].ultimoHorarioMs = horarioMs;
            mapaGrupos[chave].horarioFormatado = horarioFormatado;
          }
          if (mapaGrupos[chave].exemplos.length < 3) {
            mapaGrupos[chave].exemplos.push({
              nome: arquivo.getName(),
              url: arquivo.getUrl()
            });
          }
        }
      }
    }

    if (atingiuTempoLimite) {
      break;
    }

    const subpastas = pastaAtual.getFolders();
    const novasSubpastas = [];
    while (subpastas.hasNext()) {
      if (Date.now() - inicioExecucao > MAX_TEMPO_MS) {
        atingiuTempoLimite = true;
        filaPastas.unshift({
          id: atualInfo.id,
          caminho: caminhoAtual,
          url: urlPastaAtual
        });
        break;
      }

      const subpasta = subpastas.next();
      novasSubpastas.push({
        id: subpasta.getId(),
        caminho: `${caminhoAtual} / ${subpasta.getName()}`,
        url: subpasta.getUrl()
      });
    }

    if (novasSubpastas.length > 0) {
      filaPastas.push(...novasSubpastas);
    }

    if (atingiuTempoLimite) {
      break;
    }
  }

  if (atingiuTempoLimite) {
    props.setProperty('FILA_PASTAS_PENDENTES', JSON.stringify(filaPastas));
    props.setProperty('RESUMOS_AGRUPADOS', JSON.stringify(mapaGrupos));
    props.setProperty('TOTAL_ARQUIVOS_ACUMULADO', String(totalArquivos));
    console.log('Pausado com segurança por tempo. Pastas restantes:', filaPastas.length);
    return;
  }

  props.deleteProperty('FILA_PASTAS_PENDENTES');
  props.deleteProperty('RESUMOS_AGRUPADOS');
  props.deleteProperty('TOTAL_ARQUIVOS_ACUMULADO');

  const gruposOrdenados = Object.values(mapaGrupos).sort(
    (a, b) => b.ultimoHorarioMs - a.ultimoHorarioMs
  );

  console.log('Varredura concluída. Total de arquivos:', totalArquivos, '| Grupos:', gruposOrdenados.length);

  if (totalArquivos > 0 && gruposOrdenados.length > 0) {
    const chaveDiaHoje = formatarDataChave(agora);
    const diaSalvo = props.getProperty('DATA_ENVIOS_DIA');
    const enviosSalvos = diaSalvo === chaveDiaHoje
      ? Number(props.getProperty('ENVIOS_HOJE') || '0')
      : 0;

    if (enviosSalvos < MAX_ENVIOS_DIA) {
      enviarEmailResumido({
        destinatarios: EMAILS_DESTINO,
        nomePastaRaiz: nomePastaRaiz,
        urlRaiz: urlRaiz,
        grupos: gruposOrdenados,
        totalArquivos: totalArquivos,
        maxResumos: MAX_RESUMOS_HTML
      });

      props.setProperty('DATA_ENVIOS_DIA', chaveDiaHoje);
      props.setProperty('ENVIOS_HOJE', String(enviosSalvos + 1));
      console.log('E-mail enviado. Envios hoje:', enviosSalvos + 1, 'de', MAX_ENVIOS_DIA);
    } else {
      console.log('Limite diário de envios já atingido hoje:', enviosSalvos, 'de', MAX_ENVIOS_DIA);
    }
  }

  props.setProperty('ULTIMA_VERIFICACAO', agora.toISOString());
}

function obterResponsavelArquivo(arquivo, cacheUsuarios) {
  const fileId = arquivo.getId();

  if (typeof Drive !== 'undefined' && Drive.Files && typeof Drive.Files.get === 'function') {
    try {
      const meta = Drive.Files.get(fileId, {
        fields: 'lastModifyingUser(displayName,emailAddress),owners(displayName,emailAddress)',
        supportsAllDrives: true
      });

      const usuario = meta.lastModifyingUser || (meta.owners && meta.owners[0]);
      if (usuario) {
        const chaveUsuario = usuario.emailAddress || usuario.displayName;
        if (chaveUsuario && cacheUsuarios[chaveUsuario]) {
          return cacheUsuarios[chaveUsuario];
        }
        const nome = usuario.displayName || usuario.emailAddress || 'Usuário do Drive';
        if (chaveUsuario) {
          cacheUsuarios[chaveUsuario] = nome;
        }
        return nome;
      }
    } catch (e) {
      // Cai para o fallback do DriveApp abaixo
    }
  }

  try {
    const owner = arquivo.getOwner();
    if (owner) {
      return owner.getName() || owner.getEmail() || 'Usuário do Drive';
    }
  } catch (e) {
    // Ignora erro de permissão em drives compartilhados
  }

  return 'Usuário não identificado';
}

function enviarEmailResumido(dados) {
  const {
    destinatarios,
    nomePastaRaiz,
    urlRaiz,
    grupos,
    totalArquivos,
    maxResumos
  } = dados;

  const listaDestinatarios = Array.isArray(destinatarios)
    ? destinatarios.join(', ')
    : destinatarios;

  const gruposExibidos = grupos.slice(0, maxResumos);
  const assunto = `Novos arquivos em "${nomePastaRaiz}" (${totalArquivos})`;

  const linhasTexto = gruposExibidos.map(g => {
    const rotuloQtd = g.quantidade === 1 ? '1 arquivo' : `${g.quantidade} arquivos`;
    return `- ${g.responsavel} colocou ${rotuloQtd} na pasta ${g.pasta} (${g.horarioFormatado})`;
  });

  const corpoTexto = [
    `Resumo de novos arquivos em: ${nomePastaRaiz}`,
    `Link da pasta principal: ${urlRaiz}`,
    `Total de arquivos novos: ${totalArquivos}`,
    '',
    ...linhasTexto
  ].join('\n');

  const itensHtml = gruposExibidos.map(g => {
    const rotuloQtd = g.quantidade === 1
      ? '<strong>1 arquivo</strong>'
      : `<strong>${g.quantidade} arquivos</strong>`;

    const linkPasta = g.urlPasta || urlRaiz;
    const badgePasta = `<a href="${linkPasta}" target="_blank" style="background-color: #f3f4f6; padding: 2px 6px; border-radius: 4px; font-weight: 600; color: #1f2937; text-decoration: none;">${escaparHtml(g.pasta)}</a>`;

    const linksExemplos = g.exemplos
      .map(ex => `<a href="${ex.url}" target="_blank" style="color: #2563eb; text-decoration: none;">${escaparHtml(ex.nome)}</a>`)
      .join(' · ');

    return `
      <div style="padding: 12px 14px; border: 1px solid #e5e7eb; border-radius: 6px; margin-bottom: 10px; background-color: #ffffff;">
        <div style="font-size: 14px; color: #111827; line-height: 1.5;">
          <strong>${escaparHtml(g.responsavel)}</strong> colocou ${rotuloQtd} na pasta
          ${badgePasta}
          <span style="color: #6b7280; font-size: 12px; margin-left: 6px;">
            (${escaparHtml(g.horarioFormatado)})
          </span>
        </div>
        <div style="margin-top: 6px; font-size: 12px; color: #4b5563;">
          Exemplos: ${linksExemplos}
        </div>
      </div>
    `;
  }).join('');

  const avisoHtml = grupos.length > maxResumos
    ? `<div style="background-color: #fef3c7; border-left: 4px solid #d97706; padding: 10px 12px; margin-bottom: 14px; color: #92400e; font-size: 13px;">
         Exibindo os primeiros <strong>${maxResumos}</strong> agrupamentos de <strong>${grupos.length}</strong> encontrados.
       </div>`
    : '';

  const corpoHtml = `
    <div style="font-family: Arial, Helvetica, sans-serif; background-color: #f9fafb; padding: 24px; color: #111827;">
      <div style="max-width: 760px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden;">
        <div style="background-color: #111827; color: #ffffff; padding: 18px 24px;">
          <h2 style="margin: 0; font-size: 18px; font-weight: 600;">Resumo de novos arquivos no Google Drive</h2>
          <p style="margin: 6px 0 0; font-size: 13px; color: #d1d5db;">
            Pasta monitorada: <strong>${escaparHtml(nomePastaRaiz)}</strong>
          </p>
        </div>

        <div style="padding: 20px 24px;">
          <p style="margin: 0 0 14px; font-size: 14px; color: #374151;">
            Total de <strong>${totalArquivos}</strong> novo(s) arquivo(s) encontrado(s).
          </p>

          <p style="margin: 0 0 18px; font-size: 13px;">
            <a href="${urlRaiz}" target="_blank" style="display: inline-block; background-color: #eff6ff; color: #1d4ed8; padding: 8px 14px; border-radius: 6px; text-decoration: none; font-weight: 600; border: 1px solid #bfdbfe;">
              Abrir pasta principal
            </a>
          </p>

          ${avisoHtml}
          ${itensHtml}
        </div>
      </div>
    </div>
  `;

  MailApp.sendEmail({
    to: listaDestinatarios,
    subject: assunto,
    body: corpoTexto,
    htmlBody: corpoHtml
  });
}

function formatarDataChave(data) {
  const fuso = Session.getScriptTimeZone() || 'America/Sao_Paulo';
  return Utilities.formatDate(data, fuso, 'yyyy-MM-dd');
}

function formatarHorario(data) {
  const fuso = Session.getScriptTimeZone() || 'America/Sao_Paulo';
  return Utilities.formatDate(data, fuso, 'dd/MM HH:mm');
}

function escaparHtml(texto) {
  return String(texto)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}