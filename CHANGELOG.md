# Changelog

## Não lançado

## 0.2.6

- O controle demo saiu dos instaladores: o app lançado não mostra mais o botão na barra lateral nem o convite na
  tela sem controle. Continua no `tauri dev`, no navegador e nos testes.

## 0.2.5

- **Estabilidade dos analógicos** (nova aba no teste): pega tremida em analógico novo, principalmente módulo Hall
  effect ou TMR de reposição. Três passos curtos por analógico, sem pressa: solto por 10 s (desvio padrão, pico a
  pico, mudanças por segundo), um movimento lento em linha reta até a borda e de volta (vai-e-volta e saltos) e 5 s
  segurando na borda (variação). Nota estável, atenção ou instável com os motivos, gráfico do valor ao longo do
  tempo e as medidas também pela calibração ativa. Não é o jitter de polling da aba Latência.
- Avisa quando o controle é lido pelo sistema (gilrs), que só vê mudanças de estado na taxa de polling, e só
  compara com a última medição salva se ela veio do mesmo backend.
- Lógica pura em `crates/calibration/src/stick_stability.rs`, com os limites em constantes documentadas como pontos
  de partida do GamepadLab (não norma) e fixtures em `fixtures/stick_stability/` (estável, ruído em repouso,
  vai-e-volta, saltos e tremida só na borda).
- As capturas agora anotam a precisão (HID com o intervalo entre relatórios, ou por evento); comandos
  `analyze_stability` e `capture_discard`. Nada é enviado ao controle.
- Resultado no histórico (tipo "Estabilidade dos analógicos") e nos relatórios PNG, PDF e JSON. O filtro do
  histórico ganhou também "Saúde dos botões", que faltava.
- O controle demo ganhou o movimento lento e a borda; o analógico esquerdo dele treme de propósito.

## 0.2.4

- Novo ícone do GamepadLab (um analógico na mira), em versão escura e clara. Em Configurações → Aparência, a opção
  **Ícone do app** escolhe entre Automático (segue o tema), Escuro e Claro: muda o ícone do Dock no Mac e o da janela
  e da barra de tarefas no Windows e no Linux, além do logotipo dentro do app. O ícone instalado é o escuro.

## 0.2.3

- Novos desenhos dos controles: DualSense (também no DualShock 4), Xbox Series e Switch Pro baseados nas artes de
  Zacksly (CC BY 3.0, modificadas) e um controle genérico original no mesmo estilo (CC BY 4.0). Seguem o tema escuro,
  claro e de alto contraste, e cada parte tem um ID (`btn-cross`, `stick-left`, `trigger-l2`, `touchpad`…) que o app
  acende e move ao vivo. Artes separadas do código, com créditos em `ASSETS_LICENSE.md` e na tela Sobre.

## 0.2.2

- **Saúde dos botões** (nova aba no teste, e atalho no resultado do teste guiado): aperte cada botão escolhido
  N vezes (padrão 20) no seu ritmo e segure uma vez. O app mede chatter, apertos que não chegam, botão preso ou
  que demora a soltar, quique ao soltar e botão que solta sozinho, dá uma nota por botão (boa, atenção, ruim)
  com os motivos e diz o que fazer: limpar, trocar a tampa ou trocar o switch. Avisa quando o controle é lido
  pelo sistema (gilrs), onde chatter rápido pode passar batido; pelo HID mostra o intervalo entre relatórios.
- Lógica pura em `crates/calibration/src/button_health.rs`, com limiares em constantes e fixtures em
  `fixtures/button_health/` (saudável, chatter, falha de registro, preso, quique e um DualSense com o R1 ruim).
- O serviço de entrada grava as bordas dos botões na taxa cheia, sem enviar nada ao controle; comandos
  `button_health_start/progress/stop/cancel`.
- Resultado no histórico (tipo "Saúde dos botões") e nos relatórios PNG, PDF e JSON.
- O controle demo ganhou um R1 com defeito para mostrar a análise.
- Correção: um clique logo ao abrir o app (antes de a conexão interna terminar de carregar) era perdido; agora
  espera. Era a causa dos testes de ponta a ponta instáveis.
- Correção: a lista de controles agora é atualizada antes do aviso de conexão ou desconexão, então quem reage ao
  aviso já vê a lista nova (fazia um teste do serviço falhar às vezes no Windows).

## 0.2.1

- Versão portátil para Windows (`GamepadLab_x.y.z_x64-portable.zip`): roda sem instalar e, com o `PORTABLE.txt`
  ao lado do `.exe`, guarda dados, logs e configurações na pasta `GamepadLab-data`, sem deixar nada no perfil do
  Windows. Configurações explicam que ela se atualiza baixando o `.zip` novo. O diagnóstico mostra o modo portátil.
- `npm run version:set` também atualiza o `PKGBUILD` do Arch.

## 0.2.0

- Espanhol: interface inteira traduzida, detecção automática pelo idioma do sistema e datas no idioma escolhido.
- Novos instaladores: Windows `.exe` (além do `.msi`, agora também em espanhol), `.rpm` (Fedora/openSUSE),
  Flatpak e pacote do Arch (`gamepadlab-bin`, pronto para o AUR). O `.rpm` também instala a regra udev.
- Atualização pelo app só onde ela funciona: no Linux, instalações por apt, dnf, pacman ou Flatpak são
  atualizadas pelo gerenciador de pacotes, e as Configurações explicam isso.
- Abas do topo cabem inteiras em janelas de largura média em todos os idiomas.
- CI no Windows: os testes de integração ganharam o manifesto de controles comuns que faltava.
- Atualização automática ativada: chave de assinatura gerada, progresso do download, mensagens claras quando não
  há versão publicada ou falta internet, `npm run version:set` e checagem de tag no `release.yml`.
- Correções do primeiro teste com controle real: botão Create do DualSense agora se chama Share, contador do
  teste guiado mostra o botão atual, nomes longos cabem no círculo, anel de cobertura e bússola com tamanho fixo.
- Calibração gravada no controle: DualShock 4 e DualSense (centro e alcance com os comandos de fábrica, modo
  temporário primeiro, gravação permanente com confirmação, descartar reiniciando) e Switch Pro experimental
  (calibração do usuário na memória SPI, com backup e verificação). Travas de USB, clone, firmware, bateria e
  DualSense Edge. Simulação no controle demo.

## 0.1.0 — primeira versão

- Teste completo de controles: detecção e hotplug, até 8 controles, layouts Xbox/DS4/DualSense/Switch Pro/genérico,
  dados crus com mín/máx, teste guiado de botões, ghosting/rollover, vibração com padrões, gatilhos adaptativos e
  LEDs do DualSense, latência/polling, giroscópio, acelerômetro e touchpad.
- Calibração por software: assistente em 5 passos, análises de drift, circularidade, direções, spikes e gatilhos,
  nota de qualidade, sugestão automática, comparação antes/depois, ajustes manuais com prévia ao vivo e perfis.
- Overlay para stream, histórico em SQLite, relatórios PNG/PDF/JSON, temas, alto contraste, PT-BR/EN,
  navegação pelo controle, modo demo, diagnóstico copiável, updater configurável.
