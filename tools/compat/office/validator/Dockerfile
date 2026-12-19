# syntax=docker/dockerfile:1
# Validateur WOPI de Microsoft (MIT), compilé à un commit épinglé, avec un petit lanceur : son propre
# programme ne signe pas les demandes. Image jetable, construite par `pnpm test:office`, jamais publiée.

FROM mcr.microsoft.com/dotnet/sdk:10.0-alpine@sha256:044eb0d119adb0b9f8a2a9ad039742d61aa70ff17a8e9d67648464250da0193e AS build
# Un seul processus, tas plafonné à 1 Gio : la compilation reste possible sur un petit poste.
ENV DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    DOTNET_NOLOGO=1 \
    DOTNET_GCHeapHardLimit=0x40000000
WORKDIR /src
# BuildKit vérifie que le contenu correspond à ce commit.
ADD https://github.com/microsoft/wopi-validator-core.git#b37a6c27af243be5e7c78a3bee3ee605fcc90cb6 /src/upstream
COPY Launcher.csproj packages.lock.json Program.cs /src/launcher/
# Paquets NuGet verrouillés par version et empreinte. Pour changer de commit : retirer --locked-mode,
# construire cette étape, puis recopier /src/launcher/packages.lock.json.
RUN dotnet restore launcher/Launcher.csproj --locked-mode -m:1 -p:TargetFrameworks=net10.0 \
 && dotnet publish launcher/Launcher.csproj --no-restore -c Release -f net10.0 -o /out \
      -m:1 -nodeReuse:false -p:UseSharedCompilation=false \
      -p:TargetFrameworks=net10.0 -p:GeneratePackageOnBuild=false

FROM mcr.microsoft.com/dotnet/runtime:10.0-alpine@sha256:38a23567ebfee147f276c2bca135aaef63899ac076bfd304222803bbcba5f896
ENV DOTNET_GCHeapHardLimit=0x10000000 \
    DOTNET_EnableDiagnostics=0
WORKDIR /app
COPY --from=build /out /app
COPY --from=build /src/upstream/TestCases.xml /app/TestCases.xml
USER 1000:1000
ENTRYPOINT ["dotnet", "/app/Launcher.dll"]
