# Saves na nuvem (referência de integração)

> **Estado atual:** os slots de jogo são armazenados apenas no IndexedDB do navegador. A interface de login e sincronização pelo Firebase está desativada; não é preciso configurar Firebase para salvar localmente. Este guia documenta a integração antiga caso a sincronização na nuvem seja reativada.

Os save states em uma integração Firebase usam o Firebase Authentication e um bucket privado do Cloud Storage. A pessoa cria uma conta com nome de pasta, email e senha; a mesma conta pode ser usada em outros dispositivos. O nome identifica visualmente a pasta, enquanto o UID autenticado pelo Firebase isola os arquivos: nomes iguais não dão acesso aos saves de outra conta.

## Configuração

1. Crie um projeto Firebase e habilite o provedor **Email/Password** em **Authentication → Sign-in method**.
2. Ative o **Cloud Storage** no projeto e publique as regras de [`storage.rules`](../storage.rules). As regras restringem leitura e gravação ao UID autenticado e limitam os saves a 100 MiB.
3. Copie `.env.example` para `.env.local` e preencha as cinco variáveis `VITE_FIREBASE_*` com as configurações públicas do app Web Firebase. Elas identificam o projeto, não são credenciais administrativas; nunca coloque chaves de conta de serviço no cliente.
4. Para o GitHub Pages, cadastre `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET` e `VITE_FIREBASE_APP_ID` em **Settings → Secrets and variables → Actions → Variables**. O workflow de Pages as injeta no build.
5. Reinicie o servidor/build do Vite para carregar as variáveis.

Sem essas variáveis, o site informa que o armazenamento na nuvem não está configurado e não permite gravar saves online. Save states antigos que existiam apenas no IndexedDB permanecem no dispositivo e não são enviados automaticamente para uma conta, evitando misturar dados de pessoas diferentes no mesmo navegador.

Cada save é guardado em `users/UID/nome-da-pasta/jogo/slot-N.state`. As regras do Firebase Storage validam o UID do primeiro diretório após `users` em toda leitura e gravação; o nome da pasta nunca é usado como mecanismo de autenticação. Os arquivos não são públicos e a aplicação não contém credenciais administrativas.
