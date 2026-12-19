// Lance les cas du validateur WOPI de Microsoft, demandes signées, et écrit un résultat JSON par ligne.
// Entrée standard, en JSON : adresse du fichier, jeton, clés de preuve privées (PEM).
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Office.WopiValidator.Core;

var input = JsonSerializer.Deserialize<Input>(Console.In.ReadToEnd(), JsonSerializerOptions.Web)
    ?? throw new InvalidOperationException("entrée vide");
using var current = Key(input.Key);
using var old = Key(input.OldKey);

// Tout est lu, puis filtré ici : demander OfficeOnline au validateur le fait échouer, car ses groupes de
// coédition citent un prérequis qu'il vient d'écarter.
string[] categories = [nameof(TestCategory.WopiCore), nameof(TestCategory.OfficeOnline)];
var cases = ConfigParser.ParseExecutionData("/app/TestCases.xml", TestCategory.All)
    .Where(data => categories.Contains(data.TestCase.Category));
foreach (var data in cases)
{
    var executor = new TestCaseExecutor(
        data, input.WopiSrc, input.Token, input.TokenTtl, "newgate-wopi-validator", current, old);
    var result = executor.Execute();
    Console.WriteLine(JsonSerializer.Serialize(new
    {
        group = data.TestGroupName,
        name = result.Name,
        status = result.Status.ToString(),
        message = result.Message,
        errors = result.Errors,
        requests = result.RequestDetails.Select(r => $"{r.Name} {r.ResponseStatusCode}"),
    }, JsonSerializerOptions.Web));
}

static RSACryptoServiceProvider Key(string pem)
{
    var key = new RSACryptoServiceProvider();
    key.ImportFromPem(pem);
    return key;
}

internal sealed record Input(string WopiSrc, string Token, long TokenTtl, string Key, string OldKey);
