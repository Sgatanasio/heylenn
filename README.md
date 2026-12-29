<div align="center">

<img src="src/lib/assets/favicon.svg" alt="" width="88" height="88">

# Heylenn

**Los apuntes de la UCO, abiertos a cualquiera.**

Alternativa open source a Wuolah para estudiantes de la Universidad de Córdoba: sin anuncios y sin cuenta para leer.

[![CI](https://github.com/Sgatanasio/heylenn/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Sgatanasio/heylenn/actions/workflows/ci.yml)
[![Licencia: AGPL-3.0](https://img.shields.io/badge/licencia-AGPL--3.0-860029)](LICENSE)
[![SvelteKit](https://img.shields.io/badge/SvelteKit-3-ff3e00?logo=svelte&logoColor=white)](https://svelte.dev)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169e1?logo=postgresql&logoColor=white)](https://www.postgresql.org)

[**Visitar la web**](https://platumcini.xyz) · [Empezar](#empezar) · [Documentación](#documentación) · [Avisar de un error](https://github.com/Sgatanasio/heylenn/issues/new)

<img src="docs/images/home.png" alt="Portada de Heylenn, con los grados de la Universidad de Córdoba como libros en una estantería" width="840">

</div>

> [!NOTE]
> El proyecto se llamaba **wuolalt**, y ese nombre sigue en producción: la imagen de Docker, la base de datos, el bucket y el clúster.

## Qué ofrece

- **Abierto a cualquiera.** Ver y descargar documentos no requiere cuenta, y no hay anuncios.
- **Ordenado por asignatura.** El catálogo cubre 38 grados y más de 2.000 asignaturas de la UCO, con un buscador de grados y asignaturas.
- **Publicado por estudiantes.** Con un correo `@uco.es` puedes compartir apuntes, exámenes resueltos, ejercicios y formularios en PDF, de hasta 50 MB.
- **Sin contraseñas.** Se entra con un código de un solo uso que llega por correo, y firmas con el nombre público que elijas.
- **Retirar es borrar.** Al retirar un documento se eliminan sus datos y su PDF, y las copias de seguridad no duran más de 24 horas.

## Empezar

Necesitas [Node 26](https://nodejs.org), [pnpm 10](https://pnpm.io) y [Docker](https://www.docker.com).

```sh
git clone https://github.com/Sgatanasio/heylenn.git
cd heylenn
pnpm install
cp .env.example .env
docker compose up -d                      # PostgreSQL y MinIO
```

La aplicación no lee `.env` por sí sola, así que cárgalo en cada terminal que uses:

```sh
set -a; source .env; set +a
pnpm db:migrate                           # si PostgreSQL aún está arrancando, repítelo
pnpm catalogue:load catalogue/uco.json    # también compila el worker
pnpm dev                                  # http://localhost:5173
```

En otra terminal, arranca el worker. Es quien copia el catálogo y los documentos a las páginas, más o menos cada minuto; sin él, la portada sale vacía.

```sh
set -a; source .env; set +a
node build/worker.js
```

En desarrollo no se envían correos: el código para entrar está en el archivo más reciente de `.dev-outbox/`.

### Comandos

| Comando | Qué hace |
| --- | --- |
| `pnpm dev` | Arranca la web en modo desarrollo |
| `pnpm build` | Compila la web, el worker y los scripts |
| `pnpm test` | Tests unitarios y de integración (necesitan Docker) |
| `pnpm test:e2e` | Tests de Playwright (antes, `pnpm exec playwright install chromium`) |
| `pnpm lint` · `pnpm typecheck` | ESLint y comprobación de tipos |
| `pnpm format` | Da formato con Prettier |

La lista completa está en [`docs/development.md`](docs/development.md).

## Cómo funciona

```mermaid
flowchart LR
    V([Visitante]) --> CF[Cloudflare Tunnel]
    subgraph k3s [k3s en un portátil]
        web[web<br>SvelteKit]
        worker[worker]
        db[(PostgreSQL 17)]
    end
    CF --> web
    web --> db
    worker --> db
    web --> s3[(PDF<br>Scaleway, UE)]
    worker --> s3
    web --> mail[Brevo<br>correo]
    worker --> mail
```

Es una sola aplicación en TypeScript que se ejecuta como dos procesos: **web** sirve las páginas y los PDF, y **worker** mantiene al día lo que se muestra, envía los avisos y termina los borrados pendientes.

El código se divide en cuatro contextos, cada uno con su propio esquema de PostgreSQL, y el lint impide que uno importe el interior de otro:

| Contexto | De qué se ocupa |
| --- | --- |
| `document-publishing` | Publicar, corregir y retirar documentos |
| `academic-catalogue` | Universidades, grados y asignaturas |
| `membership` | Cuentas, sesiones y nombres públicos |
| `discovery` | Navegar y buscar en el catálogo |

Cada cambio en `main` pasa por CI, se publica como imagen en GHCR y Flux lo despliega.

## Documentación

La documentación técnica está en inglés.

| Documento | Contenido |
| --- | --- |
| [Desarrollo](docs/development.md) | Comandos, organización del código y tests |
| [Arquitectura](docs/architecture.md) | Cómo está construido y dónde se ejecuta |
| [Despliegue](docs/deployment.md) | Montar el servidor, operarlo y restaurar copias |
| [Mapa de contextos](docs/context-map.md) | Cómo se relacionan los contextos |
| [Glosario](GLOSSARY.md) | Los términos del dominio |
| [Decisiones](docs/adr) | Los ADR, con el porqué de cada decisión |

## Contribuir

Los errores y las propuestas van en los [issues](https://github.com/Sgatanasio/heylenn/issues). Si vas a hacer un cambio grande, abre uno antes para comentarlo.

Antes de abrir un pull request, pasa lo mismo que CI:

```sh
pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e
```

## Licencia

[AGPL-3.0](LICENSE). Puedes usar, modificar y alojar Heylenn. Si ofreces una versión modificada a través de la red, tienes que ofrecer también su código a quien la use.

Heylenn no es un proyecto oficial de la Universidad de Córdoba ni está relacionado con Wuolah.
