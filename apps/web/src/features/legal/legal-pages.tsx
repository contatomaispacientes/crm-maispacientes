import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Info, LegalLayout, type LegalSection } from './legal-layout';
import {
  BACKUP_RETENTION_DAYS,
  END_OF_CONTRACT_DELETION_DAYS,
  LEGAL_INFO,
  REQUEST_DEADLINE_DAYS,
} from './legal-info';

const NETWORKS = 'Instagram, Facebook, TikTok e YouTube';

function PageLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="underline underline-offset-4">
      {children}
    </Link>
  );
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="underline underline-offset-4">
      {children}
    </a>
  );
}

function Controller() {
  return (
    <>
      <strong>{LEGAL_INFO.tradeName}</strong> (<Info field="legalName" />, CNPJ <Info field="cnpj" />, com
      sede em <Info field="address" />)
    </>
  );
}

/* ------------------------------------------------------------------------------------------------ */
/* Política de Privacidade                                                                            */
/* ------------------------------------------------------------------------------------------------ */

const PRIVACY_SECTIONS: LegalSection[] = [
  {
    id: 'controlador',
    title: 'Quem é o controlador',
    content: (
      <p>
        O controlador dos dados tratados no sistema é a agência <Controller />. O sistema é uma ferramenta
        interna da agência, usada para atender os seus clientes; não é vendido nem aberto ao público.
      </p>
    ),
  },
  {
    id: 'o-que-faz',
    title: 'O que o sistema faz',
    content: (
      <p>
        A equipe da agência usa o sistema para planejar, agendar e publicar conteúdo nas redes sociais dos
        clientes (médicos e clínicas) e para acompanhar as estatísticas dessas redes ({NETWORKS}). Cada
        cliente tem um espaço separado no sistema, e a equipe só acessa os clientes para os quais tem
        permissão.
      </p>
    ),
  },
  {
    id: 'dados',
    title: 'Quais dados tratamos',
    content: (
      <>
        <p>
          <strong>Da equipe da agência:</strong> nome, e-mail, senha (guardada só como resumo criptográfico,
          nunca a senha em si), a chave da verificação em duas etapas (cifrada), o papel de acesso de cada
          pessoa e o registro das ações feitas no sistema.
        </p>
        <p>
          <strong>Das redes sociais conectadas:</strong> quando uma Página do Facebook, uma conta do
          Instagram, um perfil do TikTok ou um canal do YouTube é conectado, recebemos da rede, pela API
          oficial dela:
        </p>
        <ul>
          <li>identificadores, nome, nome de usuário e foto de perfil da Página, conta ou canal;</li>
          <li>o identificador do usuário que autorizou a conexão;</li>
          <li>tokens de acesso concedidos pela rede, guardados cifrados;</li>
          <li>as publicações feitas pelo sistema (texto, imagens, vídeos, primeiro comentário e links);</li>
          <li>
            métricas das publicações e da conta, como visualizações, alcance, curtidas, comentários,
            compartilhamentos, salvamentos e número de seguidores.
          </li>
        </ul>
        <p>
          Não lemos mensagens diretas, não coletamos dados dos seguidores um a um e não usamos as redes para
          nada além do que a agência pede no sistema.
        </p>
        <p>
          <strong>Dos clientes da agência:</strong> os e-mails que recebem o relatório mensal, o nome
          informado no link de aprovação de posts e os comentários deixados nesse link.
        </p>
        <p>
          <strong>Registros técnicos:</strong> registros de funcionamento e de erros do sistema, sem senhas,
          tokens nem e-mails completos. Endereços IP aparecem só de forma resumida (hash) no registro de
          auditoria.
        </p>
        <p>
          O sistema não foi feito para tratar dados de saúde de pacientes. O conteúdo publicado é definido
          pelo cliente e pela agência, que devem seguir as normas do conselho profissional e não expor dados
          de pacientes sem autorização.
        </p>
      </>
    ),
  },
  {
    id: 'finalidades',
    title: 'Para que usamos e com qual base legal',
    content: (
      <>
        <ul>
          <li>
            <strong>
              Agendar e publicar o conteúdo, mostrar estatísticas e enviar relatórios ao cliente:
            </strong>{' '}
            execução do contrato entre a agência e o cliente (LGPD, art. 7º, V).
          </li>
          <li>
            <strong>Dar acesso à equipe, com login e verificação em duas etapas:</strong> execução do contrato
            e legítimo interesse da agência em proteger as contas dos clientes (art. 7º, V e IX).
          </li>
          <li>
            <strong>Avisar quando uma conexão precisa ser renovada ou uma publicação falhou:</strong> execução
            do contrato (art. 7º, V).
          </li>
          <li>
            <strong>Registrar ações, prevenir abuso e corrigir erros:</strong> legítimo interesse (art. 7º,
            IX) e cumprimento de obrigação legal (art. 7º, II).
          </li>
        </ul>
        <p>
          A conexão de uma rede só acontece quando o titular da conta (ou quem a administra) autoriza o acesso
          na própria rede. Essa autorização pode ser retirada a qualquer momento (veja{' '}
          <PageLink to="/exclusao-de-dados">Exclusão de dados</PageLink>).
        </p>
        <p>Não vendemos dados, não os usamos para publicidade e não traçamos perfis de ninguém.</p>
      </>
    ),
  },
  {
    id: 'plataformas',
    title: 'Dados recebidos das plataformas',
    content: (
      <>
        <p>
          Os dados recebidos de cada rede social são usados só para o que a pessoa pediu no sistema (publicar
          e mostrar estatísticas da própria conta) e seguem as regras de cada plataforma:
        </p>
        <ul>
          <li>
            <strong>Meta (Facebook e Instagram):</strong>{' '}
            <ExternalLink href="https://developers.facebook.com/terms">
              Termos da Plataforma Meta
            </ExternalLink>{' '}
            e políticas para desenvolvedores.
          </li>
          <li>
            <strong>Google (YouTube):</strong> o uso e a transferência de dados recebidos das APIs do Google
            seguem a{' '}
            <ExternalLink href="https://developers.google.com/terms/api-services-user-data-policy">
              Política de Dados do Usuário dos Serviços de API do Google
            </ExternalLink>
            , incluindo os requisitos de Uso Limitado (Limited Use). Também valem os{' '}
            <ExternalLink href="https://www.youtube.com/t/terms">Termos de Serviço do YouTube</ExternalLink> e
            a{' '}
            <ExternalLink href="https://policies.google.com/privacy">
              Política de Privacidade do Google
            </ExternalLink>
            .
          </li>
          <li>
            <strong>TikTok:</strong>{' '}
            <ExternalLink href="https://developers.tiktok.com/doc/our-guidelines-developer-guidelines">
              Diretrizes para desenvolvedores do TikTok
            </ExternalLink>{' '}
            e termos da plataforma.
          </li>
        </ul>
        <p>
          Esses dados não são transferidos a terceiros, exceto quando necessário para prestar o serviço, por
          obrigação legal ou com a autorização do titular. Nenhuma pessoa lê os dados das contas a não ser a
          equipe que atende o cliente, ou quando for preciso para segurança, para corrigir um problema ou por
          obrigação legal. Os dados não são usados para treinar modelos de inteligência artificial.
        </p>
      </>
    ),
  },
  {
    id: 'compartilhamento',
    title: 'Com quem compartilhamos',
    content: (
      <>
        <ul>
          <li>
            <strong>Redes sociais (Meta, TikTok e Google/YouTube):</strong> pelas APIs oficiais, só para
            publicar o conteúdo e ler as estatísticas pedidas.
          </li>
          <li>
            <strong>Hospedagem:</strong> servidor virtual (VPS) na Hostinger, onde ficam o sistema e o banco
            de dados.
          </li>
          <li>
            <strong>Armazenamento de mídia e cópias de segurança:</strong> Cloudflare R2.
          </li>
          <li>
            <strong>Envio de e-mails:</strong> serviço de e-mail (SMTP) da Hostinger, para convites, avisos e
            relatórios.
          </li>
          <li>
            <strong>Monitoramento de erros:</strong> Sentry, que recebe informações técnicas dos erros, sem
            senhas nem tokens.
          </li>
        </ul>
        <p>
          Esses provedores tratam os dados só para prestar o serviço contratado. Alguns ficam fora do Brasil;
          a transferência segue a LGPD (art. 33), com as garantias contratuais oferecidas por eles. Também
          podemos informar dados a autoridades quando a lei ou uma ordem judicial exigir.
        </p>
      </>
    ),
  },
  {
    id: 'cookies',
    title: 'Cookies',
    content: (
      <p>
        Usamos só o necessário para o login funcionar: um cookie de sessão (httpOnly, seguro, restrito a este
        site), que mantém a pessoa conectada, e dados temporários da aba do navegador durante a conexão de uma
        rede ou a abertura de um link de aprovação. Não usamos cookies de publicidade nem de rastreamento.
      </p>
    ),
  },
  {
    id: 'retencao',
    title: 'Por quanto tempo guardamos',
    content: (
      <>
        <ul>
          <li>
            <strong>Contas de redes sociais:</strong> enquanto estiverem conectadas e o cliente for atendido
            pela agência. Ao desconectar uma conta, os tokens de acesso são apagados na hora e o sistema deixa
            de publicar e de ler dados dela. O histórico de publicações e de métricas fica no espaço do
            cliente até o fim do contrato ou até um pedido de exclusão.
          </li>
          <li>
            <strong>Fim do contrato:</strong> os dados do cliente são apagados em até{' '}
            {END_OF_CONTRACT_DELETION_DAYS} dias.
          </li>
          <li>
            <strong>Equipe da agência:</strong> enquanto a pessoa tiver acesso ao sistema.
          </li>
          <li>
            <strong>Cópias de segurança:</strong> guardadas por até {BACKUP_RETENTION_DAYS} dias e depois
            apagadas automaticamente.
          </li>
          <li>
            <strong>Registros de acesso:</strong> pelo prazo exigido em lei (Marco Civil da Internet, art. 15:
            seis meses).
          </li>
        </ul>
      </>
    ),
  },
  {
    id: 'seguranca',
    title: 'Como protegemos os dados',
    content: (
      <ul>
        <li>
          tokens de acesso e chaves de verificação cifrados com AES-256-GCM, nunca enviados ao navegador;
        </li>
        <li>dados de cada cliente isolados no banco de dados, com bloqueio de acesso entre clientes;</li>
        <li>acesso por pessoa e papel, com verificação em duas etapas obrigatória para administradores;</li>
        <li>senhas guardadas só como resumo criptográfico (argon2id) e bloqueio após tentativas erradas;</li>
        <li>conexões sempre por HTTPS e arquivos de mídia enviados por endereços temporários;</li>
        <li>cópias de segurança diárias e registro de auditoria das ações importantes.</li>
      </ul>
    ),
  },
  {
    id: 'direitos',
    title: 'Seus direitos',
    content: (
      <>
        <p>Pela LGPD (art. 18), o titular dos dados pode pedir, a qualquer momento:</p>
        <ul>
          <li>confirmação de que tratamos seus dados e acesso a eles;</li>
          <li>correção de dados incompletos, inexatos ou desatualizados;</li>
          <li>
            anonimização, bloqueio ou eliminação de dados desnecessários ou tratados em desacordo com a lei;
          </li>
          <li>portabilidade dos dados a outro fornecedor;</li>
          <li>eliminação dos dados tratados com o seu consentimento;</li>
          <li>informação sobre com quem compartilhamos os dados;</li>
          <li>informação sobre a possibilidade de não dar o consentimento e as consequências disso;</li>
          <li>revogação do consentimento.</li>
        </ul>
        <p>
          Para exercer qualquer direito, escreva para <Info field="privacyEmail" />. Respondemos em até{' '}
          {REQUEST_DEADLINE_DAYS} dias e podemos pedir uma confirmação de que você é o titular. Você também
          pode reclamar à Autoridade Nacional de Proteção de Dados (ANPD).
        </p>
      </>
    ),
  },
  {
    id: 'encarregado',
    title: 'Encarregado e contato',
    content: (
      <p>
        O encarregado pelo tratamento de dados pessoais é <Info field="dpoName" />, pelo e-mail{' '}
        <Info field="privacyEmail" />.
      </p>
    ),
  },
  {
    id: 'alteracoes',
    title: 'Alterações desta política',
    content: (
      <p>
        Esta política pode ser atualizada. A data de vigência no topo indica a versão atual; mudanças
        importantes são avisadas à equipe e aos clientes. Veja também os{' '}
        <PageLink to="/termos">Termos de Uso</PageLink>.
      </p>
    ),
  },
];

export function PrivacyPage() {
  return (
    <LegalLayout
      title="Política de Privacidade"
      intro={
        <p>
          Esta política explica, de forma direta, quais dados pessoais o sistema da {LEGAL_INFO.tradeName}{' '}
          trata, para quê, com quem são compartilhados e como você pode exercer os seus direitos pela Lei
          Geral de Proteção de Dados (Lei nº 13.709/2018, LGPD).
        </p>
      }
      sections={PRIVACY_SECTIONS}
    />
  );
}

/* ------------------------------------------------------------------------------------------------ */
/* Termos de Uso                                                                                      */
/* ------------------------------------------------------------------------------------------------ */

const TERMS_SECTIONS: LegalSection[] = [
  {
    id: 'servico',
    title: 'O serviço',
    content: (
      <p>
        O sistema é uma ferramenta interna da agência {LEGAL_INFO.tradeName} para planejar, agendar e publicar
        conteúdo nas redes sociais dos seus clientes (médicos e clínicas) e acompanhar as estatísticas dessas
        redes ({NETWORKS}). Ele faz parte dos serviços que a agência presta aos clientes e não é vendido
        separadamente.
      </p>
    ),
  },
  {
    id: 'contas',
    title: 'Acesso e contas',
    content: (
      <ul>
        <li>o acesso é por convite da agência; cada pessoa tem login próprio e um papel definido;</li>
        <li>cada pessoa guarda a própria senha e a verificação em duas etapas e não compartilha o acesso;</li>
        <li>qualquer suspeita de uso indevido deve ser avisada à agência na hora;</li>
        <li>
          os clientes não precisam de login: aprovam posts e conectam as próprias contas por links enviados
          pela agência, que têm validade e podem ser cancelados.
        </li>
      </ul>
    ),
  },
  {
    id: 'responsabilidades',
    title: 'Responsabilidades',
    content: (
      <>
        <p>
          <strong>O cliente</strong> garante que tem o direito de conectar as contas e de autorizar as
          publicações, e que o conteúdo enviado (textos, imagens e vídeos) não viola direitos de terceiros.
        </p>
        <p>
          <strong>A agência</strong> opera o sistema com cuidado, publica o que foi combinado com o cliente e
          protege os dados conforme a <PageLink to="/privacidade">Política de Privacidade</PageLink>.
        </p>
        <p>
          <strong>Todos</strong> se comprometem a seguir a lei, as regras de cada rede social e as normas
          profissionais aplicáveis, como as de publicidade médica dos conselhos de medicina. É proibido usar o
          sistema para spam, fraude, conteúdo ilegal ou acesso a contas de terceiros sem autorização.
        </p>
      </>
    ),
  },
  {
    id: 'conteudo',
    title: 'Conteúdo publicado',
    content: (
      <p>
        O conteúdo publicado pertence ao cliente ou à agência, conforme o contrato entre eles. O sistema só o
        guarda e o envia às redes escolhidas, e não o usa para nenhuma outra finalidade.
      </p>
    ),
  },
  {
    id: 'plataformas',
    title: 'Regras das redes sociais',
    content: (
      <p>
        As publicações e as estatísticas dependem das APIs de {NETWORKS}, que têm termos, limites de uso e
        regras próprias e podem mudar sem aviso. Ao conectar uma conta, você também aceita os termos da rede
        correspondente, incluindo os{' '}
        <ExternalLink href="https://www.youtube.com/t/terms">Termos de Serviço do YouTube</ExternalLink>. Uma
        rede pode recusar ou atrasar uma publicação, ou exigir que a conta seja conectada de novo; o sistema
        avisa quando isso acontece.
      </p>
    ),
  },
  {
    id: 'disponibilidade',
    title: 'Disponibilidade',
    content: (
      <p>
        Trabalhamos para manter o sistema no ar e publicar no horário, mas podem ocorrer interrupções por
        manutenção, falhas de provedores ou indisponibilidade das redes sociais. Publicações que não saírem no
        horário ficam visíveis no sistema para a equipe agir.
      </p>
    ),
  },
  {
    id: 'responsabilidade',
    title: 'Limitação de responsabilidade',
    content: (
      <p>
        Na medida permitida pela lei, a agência não responde por danos causados por indisponibilidade ou
        mudanças das redes sociais, por conteúdo enviado pelo cliente, por uso indevido de credenciais por
        quem as recebeu, nem por lucros cessantes. Nada nestes termos limita direitos que a lei não permite
        afastar.
      </p>
    ),
  },
  {
    id: 'encerramento',
    title: 'Encerramento',
    content: (
      <p>
        O acesso pode ser encerrado ao fim do contrato com o cliente ou em caso de violação destes termos. O
        cliente pode desconectar as contas a qualquer momento. Depois do encerramento, os dados seguem o que
        está na <PageLink to="/privacidade">Política de Privacidade</PageLink> e em{' '}
        <PageLink to="/exclusao-de-dados">Exclusão de dados</PageLink>.
      </p>
    ),
  },
  {
    id: 'lei',
    title: 'Lei aplicável e foro',
    content: (
      <p>
        Estes termos seguem a lei brasileira. Fica eleito o foro da comarca de <Info field="forumCity" /> para
        resolver qualquer questão, salvo quando a lei garantir outro foro. Dúvidas:{' '}
        <Info field="privacyEmail" />.
      </p>
    ),
  },
  {
    id: 'alteracoes',
    title: 'Alterações',
    content: (
      <p>
        Estes termos podem ser atualizados. A data de vigência no topo indica a versão atual; continuar usando
        o sistema depois de uma mudança significa aceitar a nova versão.
      </p>
    ),
  },
];

export function TermsPage() {
  return (
    <LegalLayout
      title="Termos de Uso"
      intro={
        <p>
          Estes termos regem o uso do sistema da agência <Controller />. Ao usar o sistema ou conectar uma
          conta de rede social a ele, você concorda com estes termos.
        </p>
      }
      sections={TERMS_SECTIONS}
    />
  );
}

/* ------------------------------------------------------------------------------------------------ */
/* Exclusão de dados                                                                                  */
/* ------------------------------------------------------------------------------------------------ */

const DELETION_SECTIONS: LegalSection[] = [
  {
    id: 'desconectar',
    title: 'Desconectar a conta no sistema',
    content: (
      <>
        <p>
          Peça à agência para desconectar a conta, ou, se você tem acesso ao sistema, abra o cliente, vá em{' '}
          <strong>Contas</strong> e use <strong>Desconectar</strong> na conta desejada.
        </p>
        <p>
          Na hora, os tokens de acesso são apagados e o sistema deixa de publicar e de ler dados dessa conta.
          As publicações agendadas para ela não saem mais.
        </p>
      </>
    ),
  },
  {
    id: 'remover-app',
    title: 'Remover o app nas configurações da rede',
    content: (
      <>
        <p>
          Você também pode cortar o acesso direto na rede social. Procure o app{' '}
          <Info field="platformAppName" />:
        </p>
        <p>
          <strong>Facebook</strong>
        </p>
        <ol>
          <li>Abra o Facebook e toque na sua foto ou no menu.</li>
          <li>
            Vá em <strong>Configurações e privacidade</strong> &gt; <strong>Configurações</strong>.
          </li>
          <li>
            Abra <strong>Integrações comerciais</strong> (ou <strong>Aplicativos e sites</strong>).
          </li>
          <li>
            Selecione o app e toque em <strong>Remover</strong>.
          </li>
        </ol>
        <p>
          <strong>Instagram</strong>
        </p>
        <ol>
          <li>Abra o seu perfil e toque no menu.</li>
          <li>
            Vá em <strong>Configurações e atividade</strong> &gt; <strong>Permissões do site</strong> &gt;{' '}
            <strong>Aplicativos e sites</strong>.
          </li>
          <li>
            Em <strong>Ativos</strong>, selecione o app e toque em <strong>Remover</strong>.
          </li>
        </ol>
        <p>
          Se o Instagram foi conectado por uma Página do Facebook, remova o app também no Facebook, como
          descrito acima.
        </p>
        <p>
          <strong>TikTok:</strong> no perfil, abra o menu &gt; <strong>Configurações e privacidade</strong>{' '}
          &gt; <strong>Segurança e permissões</strong> &gt; <strong>Permissões de apps</strong>, selecione o
          app e remova o acesso.
        </p>
        <p>
          <strong>Google e YouTube:</strong> acesse{' '}
          <ExternalLink href="https://myaccount.google.com/connections">
            myaccount.google.com/connections
          </ExternalLink>
          , selecione o app e escolha <strong>Excluir todas as conexões</strong>.
        </p>
        <p>
          Os nomes dos menus podem mudar um pouco conforme a versão do aplicativo. Remover o app na rede corta
          o acesso; para apagar também os dados já guardados no sistema, faça o pedido abaixo.
        </p>
      </>
    ),
  },
  {
    id: 'pedido',
    title: 'Pedir a exclusão completa por e-mail',
    content: (
      <>
        <p>
          Envie um e-mail para <Info field="privacyEmail" /> com:
        </p>
        <ul>
          <li>a rede social (Facebook, Instagram, TikTok ou YouTube);</li>
          <li>o nome ou endereço da Página, conta ou canal;</li>
          <li>um e-mail para receber a resposta.</li>
        </ul>
        <p>
          Podemos pedir uma confirmação de que você é o titular ou administrador da conta, para que ninguém
          apague dados de outra pessoa.
        </p>
      </>
    ),
  },
  {
    id: 'prazo',
    title: 'Prazo',
    content: (
      <p>
        Atendemos o pedido em até {REQUEST_DEADLINE_DAYS} dias e enviamos a confirmação por e-mail, com um
        número de protocolo.
      </p>
    ),
  },
  {
    id: 'o-que-apagamos',
    title: 'O que é apagado e o que pode ficar',
    content: (
      <>
        <p>São apagados:</p>
        <ul>
          <li>tokens de acesso e identificadores da conta e do usuário que autorizou a conexão;</li>
          <li>nome, nome de usuário e foto de perfil da conta;</li>
          <li>publicações agendadas, rascunhos, mídias e o histórico de publicações feitas pelo sistema;</li>
          <li>métricas e estatísticas coletadas da conta e das publicações.</li>
        </ul>
        <p>Podem ficar, pelo tempo que a lei exigir:</p>
        <ul>
          <li>
            registros de auditoria e de acesso necessários para cumprir obrigações legais ou defender direitos
            (por exemplo, os seis meses do Marco Civil da Internet);
          </li>
          <li>cópias de segurança, que são apagadas automaticamente em até {BACKUP_RETENTION_DAYS} dias.</li>
        </ul>
        <p>
          As publicações que já saíram continuam na rede social. Para apagá-las, exclua-as direto na rede.
        </p>
      </>
    ),
  },
];

export function DataDeletionPage() {
  return (
    <LegalLayout
      title="Exclusão de dados"
      intro={
        <p>
          Você pode pedir a qualquer momento a exclusão dos dados que o sistema da {LEGAL_INFO.tradeName}{' '}
          recebeu das suas redes sociais. Veja abaixo as três formas de fazer isso. Mais detalhes na{' '}
          <PageLink to="/privacidade">Política de Privacidade</PageLink>.
        </p>
      }
      sections={DELETION_SECTIONS}
    />
  );
}
