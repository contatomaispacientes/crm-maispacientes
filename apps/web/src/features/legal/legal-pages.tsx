import { Link } from 'react-router';
import { APP_NAME } from '@/lib/use-document-title';
import { CNPJ, CONTATO_PRIVACIDADE, RAZAO_SOCIAL } from './legal-config';
import { LegalLayout } from './legal-layout';

const REDES = 'Instagram, Facebook, TikTok e YouTube';

function Controlador() {
  return (
    <>
      {RAZAO_SOCIAL}, CNPJ {CNPJ}, que opera o {APP_NAME}
    </>
  );
}

function Contato() {
  return <strong>{CONTATO_PRIVACIDADE}</strong>;
}

export function PrivacyPage() {
  return (
    <LegalLayout title="Política de Privacidade">
      <section>
        <p>
          Esta política explica como o {APP_NAME}, plataforma da agência para agendar publicações e acompanhar
          estatísticas das redes sociais dos seus clientes (médicos e clínicas), trata os dados pessoais. O
          controlador é <Controlador />.
        </p>
      </section>
      <section>
        <h2>Dados que coletamos</h2>
        <p>Quando uma conta de rede social ({REDES}) é conectada ao sistema, recebemos dela:</p>
        <ul>
          <li>identificadores da conta e do usuário na rede;</li>
          <li>nome, nome de usuário e foto de perfil da conta;</li>
          <li>tokens de acesso concedidos pela rede, guardados cifrados;</li>
          <li>as publicações feitas pelo sistema e as publicações da conta;</li>
          <li>métricas e estatísticas das publicações e da conta (alcance, interações, seguidores).</li>
        </ul>
        <p>
          Dos usuários da agência guardamos nome, e-mail, senha (só o resumo criptográfico) e o registro das
          ações feitas no sistema.
        </p>
      </section>
      <section>
        <h2>Para que usamos</h2>
        <ul>
          <li>agendar e publicar o conteúdo definido pela agência e pelo cliente;</li>
          <li>mostrar estatísticas das redes à agência e ao cliente;</li>
          <li>avisar quando uma conexão precisa ser renovada;</li>
          <li>manter a segurança do sistema e cumprir obrigações legais.</li>
        </ul>
        <p>Não vendemos dados e não os usamos para publicidade.</p>
      </section>
      <section>
        <h2>Base legal e retenção</h2>
        <p>
          Tratamos os dados para executar o contrato entre a agência e o cliente, com o consentimento dado
          pelo titular ao autorizar a conexão na própria rede, e para cumprir obrigações legais (Lei nº
          13.709/2018, LGPD).
        </p>
        <p>
          Os dados ficam guardados enquanto a conta estiver conectada e o cliente for atendido pela agência.
          Ao desconectar uma conta, os tokens de acesso são apagados na hora. A exclusão completa pode ser
          pedida a qualquer momento, como descrito em{' '}
          <Link to="/exclusao-de-dados" className="underline underline-offset-4">
            Exclusão de dados
          </Link>
          .
        </p>
      </section>
      <section>
        <h2>Segurança</h2>
        <ul>
          <li>tokens de acesso cifrados com AES-256-GCM, nunca enviados ao navegador;</li>
          <li>dados de cada cliente isolados no banco de dados, sem acesso entre clientes;</li>
          <li>acesso por usuário e papel, com verificação em duas etapas para administradores;</li>
          <li>conexões sempre por HTTPS.</li>
        </ul>
      </section>
      <section>
        <h2>Compartilhamento</h2>
        <p>
          Os dados não são compartilhados com terceiros, exceto com as próprias redes sociais (para publicar e
          ler métricas) e com os provedores de infraestrutura que hospedam o sistema, armazenam arquivos e
          enviam e-mails, sob dever de confidencialidade.
        </p>
      </section>
      <section>
        <h2>Seus direitos</h2>
        <p>
          Pela LGPD, o titular pode pedir confirmação do tratamento, acesso, correção, anonimização,
          portabilidade, exclusão dos dados e informação sobre compartilhamento, além de revogar o
          consentimento. O acesso também pode ser revogado direto nas configurações da rede social.
        </p>
      </section>
      <section>
        <h2>Contato</h2>
        <p>
          Dúvidas e pedidos sobre privacidade: <Contato />.
        </p>
      </section>
    </LegalLayout>
  );
}

export function TermsPage() {
  return (
    <LegalLayout title="Termos de Uso">
      <section>
        <p>
          Estes termos regem o uso do {APP_NAME}, operado por <Controlador />. Ao usar o sistema ou conectar
          uma conta de rede social a ele, você concorda com estes termos.
        </p>
      </section>
      <section>
        <h2>Quem usa</h2>
        <p>
          O sistema é usado pela equipe da agência para planejar, agendar e publicar conteúdo e para
          acompanhar estatísticas das redes sociais dos seus clientes. Os clientes podem conectar as próprias
          contas por um convite enviado pela agência.
        </p>
      </section>
      <section>
        <h2>Responsabilidades</h2>
        <ul>
          <li>o cliente garante que tem o direito de conectar as contas e de autorizar as publicações;</li>
          <li>os usuários guardam as próprias credenciais e não as compartilham;</li>
          <li>
            o conteúdo publicado deve seguir a lei, as regras de cada rede e as normas profissionais
            aplicáveis, como as dos conselhos de medicina;
          </li>
          <li>é proibido usar o sistema para spam, fraude ou acesso indevido a contas de terceiros.</li>
        </ul>
      </section>
      <section>
        <h2>Conteúdo</h2>
        <p>
          O conteúdo publicado pertence ao cliente. A agência e o sistema só o usam para agendar, publicar e
          medir os resultados nas redes escolhidas.
        </p>
      </section>
      <section>
        <h2>Limites das redes sociais</h2>
        <p>
          As publicações e as estatísticas dependem das APIs de {REDES}, que têm limites de uso, regras e
          prazos próprios e podem mudar sem aviso. Uma rede pode recusar uma publicação, atrasá-la ou exigir
          que a conta seja conectada de novo. O sistema avisa quando isso acontece.
        </p>
      </section>
      <section>
        <h2>Disponibilidade</h2>
        <p>
          Buscamos manter o sistema disponível e publicar no horário, mas podem ocorrer interrupções para
          manutenção ou por falhas de terceiros. Não respondemos por indisponibilidade das redes sociais.
        </p>
      </section>
      <section>
        <h2>Privacidade e alterações</h2>
        <p>
          O tratamento de dados segue a{' '}
          <Link to="/privacidade" className="underline underline-offset-4">
            Política de Privacidade
          </Link>
          . Estes termos podem ser atualizados; a data no topo indica a versão em vigor. Contato: <Contato />.
        </p>
      </section>
    </LegalLayout>
  );
}

export function DataDeletionPage() {
  return (
    <LegalLayout title="Exclusão de dados">
      <section>
        <p>
          Você pode pedir a exclusão dos dados que o {APP_NAME} recebeu das suas redes sociais a qualquer
          momento.
        </p>
      </section>
      <section>
        <h2>Como pedir</h2>
        <ul>
          <li>
            <strong>Desconectar a conta no sistema:</strong> a agência desconecta a conta na tela de contas do
            cliente. Os tokens de acesso são apagados na hora e o sistema deixa de publicar e de ler dados
            dessa conta.
          </li>
          <li>
            <strong>Remover o acesso na rede:</strong> nas configurações de aplicativos conectados do
            Facebook, Instagram, TikTok ou Google, remova o {APP_NAME}. O token deixa de funcionar.
          </li>
          <li>
            <strong>Exclusão completa:</strong> envie um e-mail para <Contato /> informando a rede e o nome ou
            endereço da conta. Podemos pedir uma confirmação de que você é o titular.
          </li>
        </ul>
      </section>
      <section>
        <h2>Prazo</h2>
        <p>Os pedidos de exclusão completa são atendidos em até 30 dias, e você recebe a confirmação.</p>
      </section>
      <section>
        <h2>O que é apagado</h2>
        <ul>
          <li>tokens de acesso e identificadores da conta;</li>
          <li>nome, nome de usuário e foto de perfil;</li>
          <li>publicações agendadas e o histórico de publicações feitas pelo sistema;</li>
          <li>métricas e estatísticas coletadas da conta.</li>
        </ul>
        <p>
          Podemos manter, pelo prazo exigido em lei, apenas os registros de auditoria necessários para cumprir
          obrigações legais. As publicações já feitas continuam na rede social e podem ser apagadas por você
          direto nela.
        </p>
      </section>
    </LegalLayout>
  );
}
