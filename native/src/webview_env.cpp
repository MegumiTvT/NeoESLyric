#include "host.h"
namespace neo {
WebViewEnvManager& WebViewEnvManager::instance(){static WebViewEnvManager v;return v;}
void WebViewEnvManager::get(std::function<void(HRESULT,ICoreWebView2Environment*)> cb){
 if(env_){cb(S_OK,env_.Get());return;}
 // A directory error must not leave the singleton permanently "creating".
 const auto data=service().root()/"webview2_data";std::filesystem::create_directories(data);
 waiters_.push_back(std::move(cb));if(creating_)return;creating_=true;
 auto complete=Microsoft::WRL::Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>([this](HRESULT hr,ICoreWebView2Environment* e)->HRESULT{
  creating_=false;if(SUCCEEDED(hr))env_=e;auto callbacks=std::move(waiters_);waiters_.clear();
  log_event({{"event","environment"},{"hr",hr},{"shared",true}});for(auto& c:callbacks)c(hr,e);return S_OK;});
 HRESULT hr=CreateCoreWebView2EnvironmentWithOptions(nullptr,data.c_str(),nullptr,complete.Get());
 if(FAILED(hr)){creating_=false;auto callbacks=std::move(waiters_);waiters_.clear();for(auto& c:callbacks)c(hr,nullptr);}
}
HRESULT WebViewEnvManager::CreateCompositionController(HWND wnd,ICoreWebView2CreateCoreWebView2CompositionControllerCompletedHandler* cb){ComPtr<ICoreWebView2Environment3> e;if(!env_)return E_PENDING;HRESULT hr=env_.As(&e);return FAILED(hr)?hr:e->CreateCoreWebView2CompositionController(wnd,cb);}
class WebViewEnvironmentPreinit:public initquit {
public:
 void on_init()override{
  // on_init runs on the host STA. Never create a second environment or move
  // this COM call to a worker: get() coalesces preinit and panel requests.
  log_event({{"event","environment_preinit"}});
  try{WebViewEnvManager::instance().get([](HRESULT hr,ICoreWebView2Environment*){log_event({{"event","environment_preinit_ready"},{"hr",hr}});});}
  catch(const std::exception& e){log_event({{"event","environment_preinit_failed"},{"message",e.what()}});}
 }
 void on_quit()override{}
};
static initquit_factory_t<WebViewEnvironmentPreinit> environmentPreinit;
}
