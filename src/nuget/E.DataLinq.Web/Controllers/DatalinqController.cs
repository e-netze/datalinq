using E.DataLinq.Core.Models;
using E.DataLinq.Core.Services.Abstraction;
using E.DataLinq.Web.Extensions;
using E.DataLinq.Web.Models;
using E.DataLinq.Web.Razor;
using E.DataLinq.Web.Reflection;
using E.DataLinq.Web.Services;
using E.DataLinq.Web.Services.Abstraction;
using E.DataLinq.Web.Services.TokenCache;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Logging;
using System;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.Linq;
using System.Text;
using System.Threading.Tasks;

namespace E.DataLinq.Web.Controllers;

[HostAuthentication(HostAuthenticationTypes.DataLinqEngine | HostAuthenticationTypes.DataLinqAccessToken)]
public class DataLinqController : DataLinqBaseController
{
    private readonly ILogger<DataLinqController> _logger;
    private readonly DataLinqService _datalinq;
    private readonly IEnumerable<IDataLinqCustomSelectArgumentsProvider> _customArgumentProviders;
    private readonly IHostAuthenticationService _hostAuthentication;
    private readonly IDataLinqCodeIdentityService _dataLinqCodeIdentity;
    private readonly IDataLinqLogger _datalinqLogger;
    private readonly IDataLinqCacheTokenService _tokenService;
    private readonly DataLinqOptions _options;

    public DataLinqController(ILogger<DataLinqController> logger,
                              DataLinqService datalinq,
                              IHostUrlHelper hostUrlHelper,
                              IEnumerable<IDataLinqCustomSelectArgumentsProvider> customArgumentProviders,
                              IDataLinqCacheTokenService tokenService,
                              IOptions<DataLinqOptions> options,
                              IHostAuthenticationService hostAuthenication = null,
                              IDataLinqCodeIdentityService dataLinqCodeIdentity = null,
                              IDataLinqLogger datalinqLogger = null)
        : base(hostUrlHelper)
    {
        _logger = logger;
        _datalinq = datalinq;
        _customArgumentProviders = customArgumentProviders;
        _tokenService = tokenService;
        _options = options.Value;
        _hostAuthentication = hostAuthenication;
        _dataLinqCodeIdentity = dataLinqCodeIdentity;
        _datalinqLogger = datalinqLogger ?? new DataLinqNullLogger();
    }

    public IActionResult Index() => ViewResult();

    async public Task<IActionResult> Select(string __dataLinqRoute)
    {
        try
        {
            string userName =
                _hostAuthentication?.GetUser(this.HttpContext)?.Username ??
                _dataLinqCodeIdentity?.CurrentIdentity()?.Name ??
                String.Empty;

            using (var performanceLogger = _datalinqLogger.CreatePerformanceLogger(this.HttpContext, "select", __dataLinqRoute, userName))
            {
                object result = null;
                string contentType = String.Empty;
                bool succeeded = true;

                if (__dataLinqRoute == DataLinq.Core.Const.IndexViewId)
                {
                    // ToDo:
                    //var indexView = _apiTools.ExecuteToolCommand<DataLinqIndex, DataLinqEndPointQueryView>(HttpContext, "get-index-view", null, String.Empty);
                    //result = _datalinqCompiler.RenderRazorView(HttpContext, indexView, DataLinqIndex.IndexViewId, null, ui, DateTime.Now);
                    //contentType = "text/html";
                    //succeeded = true;
                }
                else
                {
                    var arguments = Request.Query.ToCollection();

                    foreach (var customArgumentProvider in _customArgumentProviders)
                    {
                        if (!String.IsNullOrEmpty(customArgumentProvider.ExclusivePrefix))
                        {
                            arguments = arguments.RemoveKeysStartsWith(customArgumentProvider.ExclusivePrefix);
                        }
                        arguments = arguments.Union(customArgumentProvider.CustomArguments(), customArgumentProvider.OverrideExisting);
                    }

                    var queryResult = await _datalinq.QueryAsync(HttpContext, __dataLinqRoute, arguments);
                    result = queryResult.result;
                    contentType = queryResult.contentType;
                    succeeded = queryResult.succeeded;
                }

                if (result is string)
                {
                    if (Request.Query["_f"] == "json")
                    {
                        return await JsonObject(new { html = result, _id = Request.Query["_id"], success = succeeded }, Request.Query["_pjson"] == "true");
                    }
                    return RawResponse(Encoding.UTF8.GetBytes((string)result), contentType, null);
                }
                else if (result is object[] && Request.Query["_f"] == "csv")
                {
                    string csv = ((object[])result).ExpandoToCsv(header: true);
                    var data = Encoding.UTF8.GetBytes(csv);
                    var dataBOM = Encoding.UTF8.GetPreamble().Concat(data).ToArray();

                    return RawResponse(dataBOM, "text/csv", new NameValueCollection { { "Content-Disposition", "attachment;filename=export.csv" } });
                }
                else if (result is object[] arr && arr.Length > 0)
                {
                    var first = arr[0];

                    if (first is IDictionary<string, object> dict &&
                        dict.TryGetValue("IsJsonApiResponse", out var val) &&
                        val is bool isMarker && isMarker)
                    {
                        var newArr = arr.Skip(1).ToArray();
                        return await JsonObjectNew(newArr, Request.Query["_pjson"] == "true");
                    }
                }


                return await JsonObject(result, Request.Query["_pjson"] == "true");
            }
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error in Select");

            return await JsonViewSuccess(false, ex.Message);
        }
    }

    async public Task<IActionResult> Report(string __dataLinqRoute, string _orderby = "")
    {
        try
        {
            string clientId = _hostAuthentication != null ? await _hostAuthentication.ClientSideAuthObjectStringAsync(HttpContext) : null,
                   authIntialText = "Authenticate...";

            if (String.IsNullOrEmpty(clientId) && _dataLinqCodeIdentity?.CurrentIdentity() != null)
            {
                authIntialText = $"DataLinq.Code: {_dataLinqCodeIdentity.CurrentIdentity().Name}";
            }

            var endPointQueryView = await _datalinq.GetReportQueryView(HttpContext, __dataLinqRoute);
            if (endPointQueryView == null)
            {
                throw new UnknownReportException($"Unknown view {__dataLinqRoute}");
            }

            this.Title = endPointQueryView.Name;

            string userName =
                _hostAuthentication?.GetUser(this.HttpContext)?.Username ??
                _dataLinqCodeIdentity?.CurrentIdentity()?.Name ??
                String.Empty;

            using (var performanceLogger = _datalinqLogger.CreatePerformanceLogger(this.HttpContext, "report", __dataLinqRoute, userName))
            {
                return ViewResult("Report", new ReportModel()
                {
                    Id = __dataLinqRoute,
                    QueryString = Request.Query.ToCollection().Clone(new string[] { "_orderby", "_readyTimeout", "_grayscale" }).ToEncodedFilterString(),
                    OrderBy = _orderby,
                    ClientSideAuthObjectString = !String.IsNullOrEmpty(clientId) ? clientId : "null",
                    AuthIntialText = authIntialText,
                    IncludedJsLibraries = (endPointQueryView.IncludedJsLibraries ?? JsLibrary.LegacyDefaultNames).Split(','),
                    PDFReportMode = endPointQueryView.PDFReportMode,
                    PDFCompatibilityNotice = endPointQueryView.PDFCompatibilityNotice,
                    PDFReportEditing = endPointQueryView.PDFReportEditing &&
                                            (_options.EnvironmentType == DataLinq.Core.DataLinqEnvironmentType.Test ||
                                             _options.EnvironmentType == DataLinq.Core.DataLinqEnvironmentType.Development) &&
                                            IsFramedRequest()
                });
            }
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error in Report");

            int statusCode = ex switch
            {
                UnknownReportException => StatusCodes.Status404NotFound,
                UnauthorizedAccessException => StatusCodes.Status403Forbidden,
                ArgumentException => StatusCodes.Status400BadRequest,
                _ => StatusCodes.Status500InternalServerError
            };

            return ReportErrorResult(statusCode, ex.Message);
        }
    }

    private sealed class UnknownReportException : ArgumentException
    {
        public UnknownReportException(string message) : base(message) { }
    }

    // Callers (e.g. Playwright) wait for html[data-dl-report-ready]; "error" lets them return immediately.
    private ContentResult ReportErrorResult(int statusCode, string message)
    {
        message ??= String.Empty;
        string html = System.Net.WebUtility.HtmlEncode(message);
        string js = System.Text.Json.JsonSerializer.Serialize(message).Replace("<", "\\u003C");

        return new ContentResult()
        {
            StatusCode = statusCode,
            ContentType = "text/html; charset=utf-8",
            Content = "<!DOCTYPE html>\n" +
                      $"<html data-dl-report-ready=\"error\" data-dl-report-error=\"{html}\">\n" +
                      "<head><meta charset=\"utf-8\"><title>Error</title></head>\n" +
                      $"<body><pre>{html}</pre>\n" +
                      $"<script>window.dataLinqReport = {{ status: 'error', errors: [{js}] }};</script>\n" +
                      "</body></html>"
        };
    }

    // PDF editing mode is only available inside the DataLinq Code live preview (iframe),
    // never when the view is opened directly in a browser tab.
    private bool IsFramedRequest()
    {
        string dest = Request.Headers["Sec-Fetch-Dest"].ToString();
        return dest.Equals("iframe", StringComparison.OrdinalIgnoreCase) ||
               dest.Equals("frame", StringComparison.OrdinalIgnoreCase);
    }

    [HttpPost]
    async public Task<IActionResult> ExecuteNonQuery(string __dataLinqRoute)
    {

        try
        {
            if (!await _datalinq.ExecuteNonQueryAsync(HttpContext, __dataLinqRoute))
            {
                throw new Exception("Error in ExcuteNonQuery: Unknown Error");
            }
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error in ExecuteNonQuery");

            return await JsonViewSuccess(false, ex.Message);
        }

        return await JsonViewSuccess(true);
    }

    public IActionResult Help()
    {
        var language = Request.Query["lang"].ToString().DefaultIfNullOrEmpty("en");

        var model = new HelpModel();
        model.SelectedLanguage = language;

        //model.Classes.Add(ClassHelp.FromTypeUseAttributes(typeof(DataLinqHelper)));
        model.Classes.Add(ClassHelp.FromTypeUseXmlDocumentation(typeof(DataLinqHelper), language));
        model.Classes.Add(ClassHelp.FromTypeUseXmlDocumentation(typeof(DataLinqPdfHelper), language, "PDF", includeExtensionMethods: false));
        model.Classes.Add(ClassHelp.FromTypeUseXmlDocumentation(typeof(DataLinqSecurityHelper), language, "SECURITY", includeExtensionMethods: false));
        model.Classes.Add(ClassHelp.FromTypeUseXmlDocumentation(typeof(JsonApiRecordExtensions), language, "Model.Records", includeExtensionMethods: false, recordsExtensionMethods: true));
        model.Selected = Request.Query["selected"];

        return ViewResult(model);
    }

    async public Task<IActionResult> ClearCachedResults()
    {
        return await JsonObject(new { success = _datalinq.ClearCachedResults() });
    }

    async public Task<IActionResult> CssProxyEndpoint(string __dataLinqRoute)
    {
        // ToDo: Wird bei jedem Aufruf geladen
        // Irgend ein Caching/Dot Modified 304 Mechanismus?

        NameValueCollection parameters = new NameValueCollection();
        parameters.Add("endpoint", __dataLinqRoute);

        string css = await _datalinq.GetEndpointCss(__dataLinqRoute);

        return RawResponse(Encoding.UTF8.GetBytes(css ?? String.Empty), "text/css", new NameValueCollection());
    }

    async public Task<IActionResult> CssProxyView(string __dataLinqRoute)
    {
        NameValueCollection parameters = new NameValueCollection();
        parameters.Add("endpoint", __dataLinqRoute);

        string css = await _datalinq.GetViewCss(__dataLinqRoute);

        return RawResponse(Encoding.UTF8.GetBytes(css ?? String.Empty), "text/css", new NameValueCollection());
    }

    async public Task<IActionResult> JsProxyEndpoint(string __dataLinqRoute)
    {
        // ToDo: Wird bei jedem Aufruf geladen
        // Irgend ein Caching/Dot Modified 304 Mechanismus?

        NameValueCollection parameters = new NameValueCollection();
        parameters.Add("endpoint", __dataLinqRoute);

        string javascript = await _datalinq.GetEndpointJavascript(__dataLinqRoute);

        return RawResponse(Encoding.UTF8.GetBytes(javascript ?? String.Empty), "text/javascript", new NameValueCollection());
    }

    async public Task<IActionResult> JsProxyView(string __dataLinqRoute)
    {
        NameValueCollection parameters = new NameValueCollection();
        parameters.Add("endpoint", __dataLinqRoute);

        string javascript = await _datalinq.GetViewJs(__dataLinqRoute);

        return RawResponse(Encoding.UTF8.GetBytes(javascript ?? String.Empty), "text/javascript", new NameValueCollection());
    }
}
