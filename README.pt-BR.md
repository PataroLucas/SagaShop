# SagaShop

[English](README.md) · **Português (Brasil)**

O SagaShop é um backend em TypeScript para uma loja com um único vendedor e um único depósito. Na **saga de checkout**, o Ordering coordena as reservas de estoque com o Inventory e as cobranças simuladas com o Payment. Cada serviço grava as alterações no próprio banco de dados.

No [exercício de concorrência](tests/s5/transport.mjs), 50 compradores disputam a última unidade de um produto em estoque. O laboratório verifica se o Ordering aceita os 50 pedidos, confirma exatamente um e não cobra nada dos outros 49 compradores.

> **Uso restrito a laboratórios locais e privados.** O checkout público está desativado. O simulador de pagamentos nunca coleta dados de cartão nem movimenta dinheiro real. As [revisões independentes de S6 e S7](PROJECT_STATE.md) estão pendentes.

## Como executar um laboratório local

Use Node.js `26.15.1` e pnpm `11.29.1`. Os laboratórios de integração também usam Linux, Bash, OpenSSL e Docker Compose. Na raiz do repositório, instale as dependências do workspace e execute o exercício de checkout no laboratório privado.

```sh
pnpm install --frozen-lockfile
pnpm test:s5
```

O [laboratório de S5](docs/reviews/s5.md#reproduce-locally) simula a disputa pela última unidade, recusas de pagamento, cancelamentos e reembolsos. Ele cria contêineres descartáveis de PostgreSQL e RabbitMQ, gera certificados temporários e remove esses recursos ao encerrar.

| Comando | O que observar |
| --- | --- |
| `pnpm test` | Testes unitários após a compilação dos pacotes compartilhados |
| `pnpm check` | Lint, verificação estrita de tipos, testes unitários e compilação dos projetos do workspace |
| `pnpm test:s2-s3` | [Fluxo de compra via HTTPS](docs/reviews/s3.md#s3-recheck) do cadastro à cotação, com as rotas de pedidos e notificações retornando 404 |
| `pnpm test:s3` | [Alterações no carrinho, cotações e ajustes de estoque](docs/reviews/s3.md#reproduce) em ambiente isolado |
| `pnpm test:s4` | [Aceite de pedidos, reservas e entrega de mensagens](docs/reviews/s4.md#reproduce-locally) com um consumidor de teste |
| `pnpm test:s6` | [Exercícios de recuperação](docs/reviews/s6.md#reproduce-locally) com uma breve interrupção do broker, reparos auditados, perda de processos e restauração offline |
| `pnpm test:s6:full` | Todos os cenários de S6, incluindo pressão nas filas, reinicializações e uma interrupção de cinco minutos |
| `pnpm test:s7` | [Traces, métricas e alertas](docs/reviews/s7.md#local-profile-and-reproduction) durante um checkout com atraso |

**Acompanhe um pedido em atraso.** Execute `pnpm lab:s7` e siga as [instruções de acesso ao Grafana](docs/reviews/s7.md#local-profile-and-reproduction). O laboratório não publica portas no host. Após o exercício, você tem até 15 minutos para procurar no Grafana o ID do trace exibido no terminal. No Jaeger, observe o intervalo entre `POST /v1/orders` e `send ReserveStock`. Compare esse intervalo com o aumento do tempo de espera da mensagem mais antiga da outbox, registrado pelo Prometheus durante a indisponibilidade do RabbitMQ. Para remover os recursos antes do fim desse prazo, pressione Enter.

## Arquitetura

No laboratório de S2 + S3, os compradores podem se cadastrar, consultar produtos, editar o carrinho e solicitar uma cotação por meio do [proxy de loopback](apps/proxy/src/main.ts). O proxy não oferece rotas de pedidos nem de notificações. O laboratório de checkout funciona separadamente e usa respostas controladas para Identity e Catalog. O cliente desse laboratório chama o Ordering diretamente via TLS mútuo.

```mermaid
flowchart TB
    subgraph shopping["Local shopping (S2 + S3)"]
        direction LR
        Client["Local client"] -->|HTTPS| Proxy["Loopback proxy"]
        Proxy -->|mTLS| Identity
        Proxy -->|mTLS| Catalog
        Proxy -->|mTLS| Cart["Ordering"]
        Proxy -->|mTLS| Stock["Inventory"]
    end
    subgraph checkout["Private checkout (S5–S7)"]
        direction LR
        Lab["Lab client"] -->|mTLS| Ordering
        Ordering <-->|AMQPS| Broker["RabbitMQ"]
        Broker <--> Inventory
        Broker <--> Payment["Simulated Payment"]
    end
    shopping ~~~ checkout
```

Cada um dos cinco serviços tem seu próprio banco de dados PostgreSQL. O Ordering grava cada comando de checkout em uma outbox na mesma transação que altera o estado do pedido. Um processo de retransmissão (relay) publica o comando no RabbitMQ. Quando uma mensagem é entregue novamente, os consumidores reutilizam os resultados armazenados para evitar cobranças ou movimentações de estoque em duplicidade.

| Serviço | Responsabilidade |
| --- | --- |
| [Identity](apps/identity/) | Usuários, permissões da equipe e sessões opacas |
| [Catalog](apps/catalog/) | Categorias, ofertas e preços em centavos de real (BRL) |
| [Ordering](apps/ordering/) | Carrinhos, cotações, histórico de pedidos, notificações e coordenação do checkout |
| [Inventory](apps/inventory/) | Saldos e movimentações de estoque, reservas e sua expiração |
| [Payment](apps/payment/) | Simulação de cobranças (aprovadas ou recusadas) e reembolsos |

## O que acontece após um timeout?

Se a resposta a `POST /v1/orders` se perder no laboratório privado, repita a requisição com os mesmos valores de `quoteId` e `Idempotency-Key`. Se o Ordering já tiver aceitado o pedido, a [repetição da requisição](docs/contracts/http.md#replays-and-conflicts) devolve a resposta original `202 Accepted` com o status `RESERVING`, mesmo que o pedido já tenha sido confirmado. **Para consultar o estado atual, faça um GET na URL indicada no cabeçalho `Location`.**

A cotação fixa os preços por 120 segundos sem reservar estoque. Ao aceitar o pedido, o Ordering consome uma versão do carrinho e inicia o prazo de 90 segundos para a confirmação. O Inventory mantém a reserva de estoque por até 60 segundos. O Ordering só confirma a compra depois de registrar a cobrança simulada no valor total da cotação e a baixa correspondente no estoque.

```mermaid
stateDiagram-v2
    [*] --> RESERVING: Order accepted
    RESERVING --> AUTHORIZING: StockReserved
    AUTHORIZING --> COMMITTING: PaymentApproved
    COMMITTING --> CONFIRMED: StockCommitted

    RESERVING --> COMPENSATING: StockRejected
    AUTHORIZING --> COMPENSATING: PaymentDeclined
    COMMITTING --> COMPENSATING: StockCommitRejected
    CONFIRMED --> COMPENSATING: Full cancellation
    COMPENSATING --> FAILED: Effects undone after failure
    COMPENSATING --> CANCELLED: Effects undone after cancellation
```

A expiração da reserva, o vencimento do prazo ou um cancelamento permitido pelas regras do pedido também podem interromper qualquer etapa antes da confirmação. Em caso de falha ou cancelamento, o Ordering envia os comandos `UndoStock` e `ReversePayment`, mesmo que os comandos originais ainda estejam em trânsito. O pedido permanece em `COMPENSATING` até que os dois serviços comprovem que não há mais estoque alocado nem cobrança e que comandos atrasados não podem recriar nenhum desses efeitos. Se houver evidências conflitantes, a conclusão do processo fica bloqueada até a revisão do caso.

## Leitura complementar

- [Arquitetura do sistema e diagramas C4](docs/architecture/proposal.md) · [Decisões de arquitetura](docs/adr/decisions.md) · [Modelo de dados](docs/architecture/data.md)
- [Protocolo de checkout](docs/architecture/checkout.md) · [Contratos HTTP](docs/contracts/http.md) · [Contratos de mensagens](docs/contracts/messages.md)
- [Modelo de ameaças](docs/security/threat-model.md) · [Operações](docs/architecture/operations.md) · [Guia de recuperação](docs/runbooks/recovery.md)
- [Matriz de verificação](docs/testing/verification.md) · [Revisões dos laboratórios](docs/reviews/) · [Plano de evolução](ROADMAP.md) · [Registro de tarefas](TASKS.md)
